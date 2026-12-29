import { evaluateRule, nextState, type AlertRule, type Notification } from '@driftline/shared';
import type { EngineClient } from './engine-client';
import type { LiveBus } from './live';
import type { DemoStore } from './state';

const MINUTE = 60_000;
const iso = (t: number) => new Date(t).toISOString();

/**
 * The alerts service, in the browser: every 10 s each enabled rule gets its
 * window values from the engine and goes through the same pure rule engine
 * and state machine as apps/alerts (evaluateRule + nextState from
 * packages/shared). State changes write history, a notification and (for
 * rules with a webhook) a delivery record, then push the notification over
 * the live stream so the bell and toasts update at once.
 */
export class DemoAlerts {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    private store: DemoStore,
    private engine: EngineClient,
    private bus: LiveBus,
  ) {}

  /** Apply one evaluation. Returns the notification for a fired/resolved transition. */
  private apply(rule: AlertRule, windows: number[], now: number, replay: boolean): Notification | null {
    const s = this.store.state;
    const config = { name: rule.name, metric: rule.metric, windowMinutes: rule.windowMinutes, condition: rule.condition };
    const ev = evaluateRule(config, windows);
    const next = nextState({ state: rule.state, lastTriggeredAt: rule.lastTriggeredAt ? Date.parse(rule.lastTriggeredAt) : null }, ev.breached, now, rule.cooldownMinutes);
    rule.state = next.state;
    rule.lastEvaluatedAt = iso(now);
    rule.lastValue = ev.value;
    if (next.transition === 'fired') rule.lastTriggeredAt = iso(now);
    if (next.transition !== 'fired' && next.transition !== 'resolved') return null;

    const firing = next.transition === 'fired';
    const eventId = this.store.id();
    s.alertEvents.unshift({ id: eventId, ruleId: rule.id, ruleName: rule.name, state: next.state, value: ev.value, score: ev.score, message: ev.message, createdAt: iso(now) });
    if (s.alertEvents.length > 500) s.alertEvents.length = 500;
    const notification: Notification = {
      id: this.store.id(),
      projectId: rule.projectId,
      alertEventId: eventId,
      title: firing ? `Alert: ${rule.name}` : `Resolved: ${rule.name}`,
      body: ev.message,
      severity: firing ? (rule.condition.kind === 'anomaly' ? 'warning' : 'critical') : 'resolved',
      readAt: replay ? iso(now) : null,
      createdAt: iso(now),
    };
    s.notifications.unshift(notification);
    if (s.notifications.length > 200) s.notifications.length = 200;
    if (rule.webhookUrl) {
      s.deliveries.unshift({
        id: this.store.id(),
        alertEventId: eventId,
        url: rule.webhookUrl,
        status: 'delivered',
        attempts: 1,
        maxAttempts: 8,
        lastStatus: null,
        lastError: 'simulated: the demo does not send webhooks',
        nextAttemptAt: iso(now),
        deliveredAt: iso(now),
        createdAt: iso(now),
      });
      if (s.deliveries.length > 100) s.deliveries.length = 100;
    }
    return notification;
  }

  async runCycle(now = Date.now()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const rules = this.store.state.rules.filter((r) => r.enabled);
      const results = await Promise.all(rules.map((r) => this.engine.call<{ windows: number[] }>('ruleWindows', { pid: r.projectId, rule: r, now })));
      const fresh: Notification[] = [];
      rules.forEach((rule, i) => {
        // The rule may have been edited or deleted while we waited.
        const current = this.store.state.rules.find((r) => r.id === rule.id);
        if (!current || current !== rule) return;
        const n = this.apply(rule, results[i]!.windows, now, false);
        if (n) fresh.push(n);
      });
      this.store.save();
      for (const n of fresh) this.bus.notify(n.projectId, n);
    } finally {
      this.running = false;
    }
  }

  /**
   * Evaluate every rule once a minute over the simulated history, so the
   * demo opens with the alert history the data implies (the seeded
   * payment-gateway incident fires and resolves "Checkout errors spike").
   */
  async replay(from: number, to: number): Promise<void> {
    const nows: number[] = [];
    for (let t = Math.ceil(from / MINUTE) * MINUTE; t < to; t += MINUTE) nows.push(t + 30_000);
    const rules = this.store.state.rules.filter((r) => r.enabled);
    const series = await Promise.all(rules.map((r) => this.engine.call<number[][]>('ruleWindowsAt', { pid: r.projectId, rule: r, nows })));
    rules.forEach((rule, i) => nows.forEach((now, k) => this.apply(rule, series[i]![k]!, now, true)));
    const st = this.store.state;
    st.alertEvents.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    st.notifications.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    // The newest replayed notification stays unread, so the bell has something to show.
    const latest = this.store.state.notifications[0];
    if (latest) latest.readAt = null;
    this.store.state.replayed = true;
    this.store.save();
  }

  start(): void {
    void this.runCycle();
    this.timer = setInterval(() => void this.runCycle(), 10_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
