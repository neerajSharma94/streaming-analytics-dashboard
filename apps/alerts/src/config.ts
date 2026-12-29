import { hostname } from 'node:os';
import { envBool, envInt, envString } from '@driftline/node-kit';

export function loadConfig() {
  return {
    instanceId: envString('ALERTS_INSTANCE_ID', `${hostname()}-${process.pid}`),
    metricsPort: envInt('ALERTS_METRICS_PORT', 9403),
    evaluateEveryMs: envInt('ALERTS_INTERVAL_MS', 30_000),
    leaderTtlMs: envInt('ALERTS_LEADER_TTL_MS', 15_000),
    concurrency: envInt('ALERTS_CONCURRENCY', 4),
    webhookPollMs: envInt('WEBHOOK_POLL_MS', 1000),
    webhookTimeoutMs: envInt('WEBHOOK_TIMEOUT_MS', 5000),
    webhookSecret: envString('WEBHOOK_SIGNING_SECRET', 'dev-only-webhook-secret'),
    /** Block webhooks to private/loopback addresses (SSRF guard). Off in local dev and tests. */
    allowPrivateWebhooks: envBool('ALLOW_PRIVATE_WEBHOOKS', true),
  };
}

export type AlertsConfig = ReturnType<typeof loadConfig>;
