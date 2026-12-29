import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

export function createAlertMetrics(registry: Registry) {
  return {
    evaluations: new Counter({
      name: 'dl_alerts_evaluations_total',
      help: 'Rule evaluations by result',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    transitions: new Counter({
      name: 'dl_alerts_transitions_total',
      help: 'State transitions (fired / resolved / suppressed)',
      labelNames: ['transition'] as const,
      registers: [registry],
    }),
    cycle: new Histogram({
      name: 'dl_alerts_cycle_duration_seconds',
      help: 'Time to evaluate all enabled rules once',
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [registry],
    }),
    webhooks: new Counter({
      name: 'dl_alerts_webhook_attempts_total',
      help: 'Webhook delivery attempts by result',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    leader: new Gauge({ name: 'dl_alerts_is_leader', help: '1 if this instance runs the evaluator', registers: [registry] }),
  };
}

export type AlertMetrics = ReturnType<typeof createAlertMetrics>;
