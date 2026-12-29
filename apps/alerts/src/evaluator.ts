import type { Logger } from 'pino';
import { fetchRuleWindows, withTransaction, type Pool } from '@driftline/db';
import type { Redis } from '@driftline/node-kit';
import { evaluateRule, KEYS, nextState, type AlertRuleConfig, type AlertState, type Notification } from '@driftline/shared';
import type { AlertMetrics } from './metrics.js';

interface RuleRow {
  id: number;
  project_id: number;
  name: string;
  metric: AlertRuleConfig['metric'];
  window_minutes: number;
  condition: AlertRuleConfig['condition'];
  cooldown_minutes: number;
  webhook_url: string | null;
  state: AlertState;
  last_triggered_at: Date | null;
}

export interface CycleResult {
  evaluated: number;
  fired: number;
  resolved: number;
  suppressed: number;
  errors: number;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++] as T);
  });
  await Promise.all(workers);
}

/**
 * Evaluates every enabled rule once. Each state change is written in one
 * transaction (rule state + alert event + in-app notification + webhook
 * outbox row), then announced on Redis pub/sub so open dashboards show it
 * immediately. Webhooks are delivered separately from the outbox, so a slow
 * receiver never delays evaluation.
 */
export class RuleEvaluator {
  constructor(
    private pool: Pool,
    private redis: Redis,
    private opts: { concurrency: number; metrics?: AlertMetrics; log?: Logger; now?: () => number },
  ) {}

  async runCycle(): Promise<CycleResult> {
    const end = this.opts.metrics?.cycle.startTimer();
    const result: CycleResult = { evaluated: 0, fired: 0, resolved: 0, suppressed: 0, errors: 0 };
    const rules = (await this.pool.query<RuleRow>('SELECT * FROM alert_rules WHERE enabled ORDER BY id')).rows;
    await mapLimit(rules, this.opts.concurrency, async (rule) => {
      try {
        const t = await this.evaluate(rule);
        result.evaluated++;
        if (t === 'fired') result.fired++;
        else if (t === 'resolved') result.resolved++;
        else if (t === 'suppressed') result.suppressed++;
        this.opts.metrics?.evaluations.inc({ result: 'ok' });
      } catch (err) {
        result.errors++;
        this.opts.metrics?.evaluations.inc({ result: 'error' });
        this.opts.log?.error({ err, ruleId: rule.id }, 'rule evaluation failed');
      }
    });
    end?.();
    return result;
  }

  async evaluate(rule: RuleRow): Promise<string | null> {
    const now = (this.opts.now ?? Date.now)();
    const config = { name: rule.name, metric: rule.metric, windowMinutes: rule.window_minutes, condition: rule.condition };
    const { windows } = await fetchRuleWindows(this.pool, rule.project_id, config, now);
    const ev = evaluateRule(config, windows);
    const next = nextState(
      { state: rule.state, lastTriggeredAt: rule.last_triggered_at?.getTime() ?? null },
      ev.breached,
      now,
      rule.cooldown_minutes,
    );
    if (next.transition) this.opts.metrics?.transitions.inc({ transition: next.transition });

    const notification = await withTransaction(this.pool, async (c) => {
      // Guard against a concurrent edit: only move from the state we read.
      const upd = await c.query(
        `UPDATE alert_rules SET state = $2, last_evaluated_at = to_timestamp($3 / 1000.0), last_value = $4,
                last_triggered_at = CASE WHEN $5 THEN to_timestamp($3 / 1000.0) ELSE last_triggered_at END
         WHERE id = $1 AND state = $6`,
        [rule.id, next.state, now, ev.value, next.transition === 'fired', rule.state],
      );
      if (upd.rowCount === 0 || (next.transition !== 'fired' && next.transition !== 'resolved')) return null;

      const firing = next.transition === 'fired';
      const event = await c.query<{ id: number; created_at: Date }>(
        `INSERT INTO alert_events (rule_id, project_id, state, value, score, message)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, created_at`,
        [rule.id, rule.project_id, next.state, ev.value, ev.score, ev.message],
      );
      const eventId = event.rows[0]!.id;
      const severity: Notification['severity'] = firing ? (rule.condition.kind === 'anomaly' ? 'warning' : 'critical') : 'resolved';
      const title = firing ? `Alert: ${rule.name}` : `Resolved: ${rule.name}`;
      const n = await c.query<{ id: number; created_at: Date }>(
        `INSERT INTO notifications (project_id, alert_event_id, title, body, severity)
         VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
        [rule.project_id, eventId, title, ev.message, severity],
      );
      if (rule.webhook_url) {
        await c.query('INSERT INTO webhook_deliveries (alert_event_id, url, payload) VALUES ($1, $2, $3)', [
          eventId,
          rule.webhook_url,
          {
            type: firing ? 'alert.fired' : 'alert.resolved',
            alertEventId: eventId,
            rule: { id: rule.id, name: rule.name, projectId: rule.project_id },
            value: ev.value,
            score: ev.score,
            message: ev.message,
            at: new Date(now).toISOString(),
          },
        ]);
      }
      const notification: Notification = {
        id: n.rows[0]!.id,
        projectId: rule.project_id,
        alertEventId: eventId,
        title,
        body: ev.message,
        severity,
        readAt: null,
        createdAt: n.rows[0]!.created_at.toISOString(),
      };
      return notification;
    });

    if (notification) {
      this.opts.log?.info({ ruleId: rule.id, transition: next.transition, value: ev.value }, ev.message);
      await this.redis.publish(KEYS.notifyChannel(rule.project_id), JSON.stringify(notification)).catch(() => undefined);
    }
    return next.transition;
  }
}
