import { createPool } from '@driftline/db';
import { createLogger, createRedis, createRegistry, onShutdown, startMetricsServer } from '@driftline/node-kit';
import { buildIngestApp } from './app.js';
import { BackpressureMonitor } from './backpressure.js';
import { loadConfig } from './config.js';
import { ApiKeyResolver } from './keys.js';
import { createIngestMetrics } from './metrics.js';
import { TokenBucket } from './rate-limit.js';

const config = loadConfig();
const log = createLogger('ingest');
const pool = createPool({ max: 4, applicationName: 'driftline-ingest' });
const redis = createRedis('ingest');
const registry = createRegistry('ingest');
const metrics = createIngestMetrics(registry);

const keys = new ApiKeyResolver(pool, config.apiKeyCacheTtlMs);
keys.startUsageFlusher();
const backpressure = new BackpressureMonitor(redis, {
  highWatermark: config.lagHighWatermark,
  lowWatermark: config.lagLowWatermark,
  memoryHighRatio: config.memoryHighRatio,
});
backpressure.start();
setInterval(() => metrics.lag.set(backpressure.lag), 1000).unref();

const app = await buildIngestApp({
  config,
  redis,
  keys,
  bucket: new TokenBucket(redis, config.rateLimitBurst, config.rateLimitPerSec),
  backpressure,
  metrics,
  logger: log,
});

await app.listen({ port: config.port, host: config.host });
const metricsServer = await startMetricsServer(registry, config.metricsPort, async () => (await redis.ping()) === 'PONG');
log.info({ port: config.port, metricsPort: config.metricsPort }, 'ingest listening');

onShutdown(log, [
  () => app.close(),
  () => new Promise((r) => metricsServer.close(r)),
  () => backpressure.stop(),
  () => keys.flushUsage(),
  () => keys.stop(),
  () => redis.quit(),
  () => pool.end(),
]);
