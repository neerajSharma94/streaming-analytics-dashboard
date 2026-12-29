import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { fetchRuleWindows } from '@driftline/db';
import { alertRuleInputSchema, evaluateRule, type AlertEvent, type AlertRule, type Notification } from '@driftline/shared';
import { HttpError } from '../auth.js';
import type { ApiContext } from '../context.js';
import { idParams, parse, projectParams } from '../http.js';

interface RuleRow {
  id: number;
  project_id: number;
  name: string;
  enabled: boolean;
  metric: AlertRule['metric'];
  window_minutes: number;
  condition: AlertRule['condition'];
  cooldown_minutes: number;
  webhook_url: string | null;
  state: AlertRule['state'];
  last_evaluated_at: Date | null;
  last_value: number | null;
  last_triggered_at: Date | null;
  created_at: Date;
}

export const toRule = (r: RuleRow): AlertRule => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  enabled: r.enabled,
  metric: r.metric,
  windowMinutes: r.window_minutes,
  condition: r.condition,
  cooldownMinutes: r.cooldown_minutes,
  webhookUrl: r.webhook_url,
  state: r.state,
  lastEvaluatedAt: r.last_evaluated_at?.toISOString() ?? null,
  lastValue: r.last_value,
  lastTriggeredAt: r.last_triggered_at?.toISOString() ?? null,
  createdAt: r.created_at.toISOString(),
});

const readBody = z.object({ ids: z.array(z.number().int().positive()).max(500).optional() });

export function alertRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get('/api/projects/:pid/alerts/rules', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const r = await ctx.pool.query<RuleRow>('SELECT * FROM alert_rules WHERE project_id = $1 ORDER BY id', [pid]);
    return r.rows.map(toRule);
  });

  app.post('/api/projects/:pid/alerts/rules', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.write(req, pid);
    const b = parse(alertRuleInputSchema, req.body);
    const r = await ctx.pool.query<RuleRow>(
      `INSERT INTO alert_rules (project_id, name, enabled, metric, window_minutes, condition, cooldown_minutes, webhook_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [pid, b.name, b.enabled, b.metric, b.windowMinutes, b.condition, b.cooldownMinutes, b.webhookUrl],
    );
    return reply.code(201).send(toRule(r.rows[0]!));
  });

  app.put('/api/projects/:pid/alerts/rules/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const b = parse(alertRuleInputSchema, req.body);
    // Changing the definition resets state so the new condition starts clean.
    const r = await ctx.pool.query<RuleRow>(
      `UPDATE alert_rules SET name = $3, enabled = $4, metric = $5, window_minutes = $6, condition = $7,
              cooldown_minutes = $8, webhook_url = $9, state = 'ok'
       WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, pid, b.name, b.enabled, b.metric, b.windowMinutes, b.condition, b.cooldownMinutes, b.webhookUrl],
    );
    if (!r.rows[0]) throw new HttpError(404, 'rule not found');
    return toRule(r.rows[0]);
  });

  app.delete('/api/projects/:pid/alerts/rules/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query('DELETE FROM alert_rules WHERE id = $1 AND project_id = $2', [id, pid]);
    if (!r.rowCount) throw new HttpError(404, 'rule not found');
    return { ok: true };
  });

  /** Dry run: evaluate an unsaved rule against current data, with the windows it looked at. */
  app.post('/api/projects/:pid/alerts/preview', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const rule = parse(alertRuleInputSchema, req.body);
    // Show a few hours of context in the preview chart (12-48 windows).
    const context = Math.min(48, Math.max(12, Math.ceil(360 / rule.windowMinutes)));
    const { end, windows } = await fetchRuleWindows(ctx.pool, pid, rule, Date.now(), context);
    return { end, windowMinutes: rule.windowMinutes, windows, evaluation: evaluateRule(rule, windows) };
  });

  app.get('/api/projects/:pid/alerts/events', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const { limit, ruleId } = parse(
      z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), ruleId: z.coerce.number().int().positive().optional() }),
      req.query,
    );
    const r = await ctx.pool.query<{
      id: number;
      rule_id: number;
      rule_name: string;
      state: AlertEvent['state'];
      value: number;
      score: number | null;
      message: string;
      created_at: Date;
    }>(
      `SELECT e.id, e.rule_id, r.name AS rule_name, e.state, e.value, e.score, e.message, e.created_at
       FROM alert_events e JOIN alert_rules r ON r.id = e.rule_id
       WHERE e.project_id = $1 AND ($3::bigint IS NULL OR e.rule_id = $3)
       ORDER BY e.created_at DESC LIMIT $2`,
      [pid, limit, ruleId ?? null],
    );
    return r.rows.map(
      (e): AlertEvent => ({
        id: e.id,
        ruleId: e.rule_id,
        ruleName: e.rule_name,
        state: e.state,
        value: e.value,
        score: e.score,
        message: e.message,
        createdAt: e.created_at.toISOString(),
      }),
    );
  });

  app.get('/api/projects/:pid/alerts/deliveries', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query(
      `SELECT d.id, d.alert_event_id AS "alertEventId", d.url, d.status, d.attempts, d.max_attempts AS "maxAttempts",
              d.last_status AS "lastStatus", d.last_error AS "lastError", d.next_attempt_at AS "nextAttemptAt",
              d.delivered_at AS "deliveredAt", d.created_at AS "createdAt"
       FROM webhook_deliveries d JOIN alert_events e ON e.id = d.alert_event_id
       WHERE e.project_id = $1 ORDER BY d.id DESC LIMIT 100`,
      [pid],
    );
    return r.rows;
  });

  app.get('/api/projects/:pid/notifications', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const r = await ctx.pool.query<{
      id: number;
      project_id: number;
      alert_event_id: number | null;
      title: string;
      body: string;
      severity: Notification['severity'];
      read_at: Date | null;
      created_at: Date;
    }>('SELECT * FROM notifications WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50', [pid]);
    const unread = await ctx.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM notifications WHERE project_id = $1 AND read_at IS NULL',
      [pid],
    );
    return {
      unread: unread.rows[0]!.n,
      items: r.rows.map(
        (n): Notification => ({
          id: n.id,
          projectId: n.project_id,
          alertEventId: n.alert_event_id,
          title: n.title,
          body: n.body,
          severity: n.severity,
          readAt: n.read_at?.toISOString() ?? null,
          createdAt: n.created_at.toISOString(),
        }),
      ),
    };
  });

  app.post('/api/projects/:pid/notifications/read', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const { ids } = parse(readBody, req.body ?? {});
    const r = await ctx.pool.query(
      `UPDATE notifications SET read_at = now()
       WHERE project_id = $1 AND read_at IS NULL AND ($2::bigint[] IS NULL OR id = ANY($2))`,
      [pid, ids ?? null],
    );
    return { updated: r.rowCount };
  });
}
