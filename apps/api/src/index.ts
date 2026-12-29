import { createPool } from '@driftline/db';
import {
  createBlockingRedis,
  createLogger,
  createRedis,
  createRegistry,
  onShutdown,
  startMetricsServer,
} from '@driftline/node-kit';
import { buildApiApp } from './app.js';
import { AccessResolver, SessionSigner } from './auth.js';
import { loadConfig } from './config.js';
import { ResponseCache } from './http.js';
import { LiveHub } from './live/hub.js';
import { createApiMetrics } from './metrics.js';
import { QueryRunner } from './queries/db.js';
import { SystemMonitor } from './system.js';

const config = loadConfig();
const log = createLogger('api');
const pool = createPool({ max: 12, applicationName: 'driftline-api' });
const redis = createRedis('api');
const sub = createBlockingRedis('api-sub');
const registry = createRegistry('api');
const metrics = createApiMetrics(registry);

const signer = new SessionSigner(config.sessionSecret, config.sessionTtlDays);
const hub = new LiveHub(sub, redis, metrics, log);
await hub.start();
const system = new SystemMonitor(redis, config.scrapeTargets, registry, config.healthSampleMs);
system.start();

const app = await buildApiApp({
  config,
  pool,
  redis,
  q: new QueryRunner(pool, metrics.query),
  access: new AccessResolver(pool, signer),
  signer,
  cache: new ResponseCache(redis, config.cacheTtlSeconds, metrics),
  hub,
  system,
  metrics,
  log,
});

await app.listen({ port: config.port, host: config.host });
const metricsServer = await startMetricsServer(registry, config.metricsPort);
log.info({ port: config.port, metricsPort: config.metricsPort }, 'api listening');

onShutdown(log, [
  () => hub.stop(),
  () => app.close(),
  () => new Promise((r) => metricsServer.close(r)),
  () => system.stop(),
  () => sub.quit(),
  () => redis.quit(),
  () => pool.end(),
]);
