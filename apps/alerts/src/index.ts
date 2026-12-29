import { createPool } from '@driftline/db';
import { createLogger, createRedis, createRegistry, onShutdown, startMetricsServer } from '@driftline/node-kit';
import { KEYS } from '@driftline/shared';
import { loadConfig } from './config.js';
import { RuleEvaluator } from './evaluator.js';
import { LeaderLease } from './leader.js';
import { createAlertMetrics } from './metrics.js';
import { WebhookDispatcher } from './webhooks.js';

const config = loadConfig();
const log = createLogger('alerts');
const pool = createPool({ max: 6, applicationName: 'driftline-alerts' });
const redis = createRedis('alerts');
const registry = createRegistry('alerts');
const metrics = createAlertMetrics(registry);

const lease = new LeaderLease(redis, KEYS.alertsLeader, config.instanceId, config.leaderTtlMs);
const evaluator = new RuleEvaluator(pool, redis, { concurrency: config.concurrency, metrics, log });
const webhooks = new WebhookDispatcher(pool, {
  secret: config.webhookSecret,
  timeoutMs: config.webhookTimeoutMs,
  allowPrivate: config.allowPrivateWebhooks,
  metrics,
  log,
});

let stopping = false;
// Latest handle per loop (self-scheduling loops replace their own timer).
const timers: Record<'renew' | 'cycle' | 'pump', NodeJS.Timeout | undefined> = { renew: undefined, cycle: undefined, pump: undefined };

// Leadership: renew at a third of the TTL.
const renew = async () => {
  const was = lease.isLeader;
  const is = await lease.refresh().catch(() => false);
  metrics.leader.set(is ? 1 : 0);
  if (is !== was) log.info({ leader: is }, is ? 'acquired evaluator lease' : 'lost evaluator lease');
};
await renew();
timers.renew = setInterval(() => void renew(), Math.max(1000, Math.floor(config.leaderTtlMs / 3)));

// Evaluation loop (leader only). Self-scheduling so cycles never overlap.
const cycle = async () => {
  if (stopping) return;
  if (lease.isLeader) {
    const r = await evaluator.runCycle().catch((err) => {
      log.error({ err }, 'evaluation cycle failed');
      return null;
    });
    if (r && (r.fired || r.resolved)) log.info(r, 'evaluation cycle');
  }
  timers.cycle = setTimeout(() => void cycle(), config.evaluateEveryMs);
};
void cycle();

// Webhook outbox (every instance).
const pump = async () => {
  if (stopping) return;
  const n = await webhooks.runOnce().catch((err) => {
    log.error({ err }, 'webhook pump failed');
    return 0;
  });
  timers.pump = setTimeout(() => void pump(), n > 0 ? 0 : config.webhookPollMs);
};
void pump();

const metricsServer = await startMetricsServer(registry, config.metricsPort, async () => {
  await pool.query('SELECT 1');
  return true;
});
log.info({ instance: config.instanceId, intervalMs: config.evaluateEveryMs }, 'alerts worker started');

onShutdown(log, [
  () => {
    stopping = true;
    for (const t of Object.values(timers)) clearTimeout(t);
  },
  () => lease.release(),
  () => new Promise((r) => metricsServer.close(r)),
  () => redis.quit(),
  () => pool.end(),
]);
