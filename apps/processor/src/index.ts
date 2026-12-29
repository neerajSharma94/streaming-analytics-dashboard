import { createPool } from '@driftline/db';
import {
  createBlockingRedis,
  createLogger,
  createRedis,
  createRegistry,
  onShutdown,
  startMetricsServer,
} from '@driftline/node-kit';
import { loadConfig } from './config.js';
import { StreamConsumer } from './consumer.js';
import { LivePublisher } from './live.js';
import { createProcessorMetrics } from './metrics.js';
import { pruneDeadConsumers, startStatsPoller } from './stats.js';
import { EventWriter } from './writer.js';

const config = loadConfig();
const log = createLogger('processor');
const pool = createPool({ max: 4, applicationName: 'driftline-processor' });
const redis = createRedis('processor');
const blocking = createBlockingRedis('processor-read');
const registry = createRegistry('processor');
const metrics = createProcessorMetrics(registry);

const consumer = new StreamConsumer({
  blocking,
  redis,
  writer: new EventWriter(pool),
  live: new LivePublisher(redis),
  metrics,
  log,
  config,
});

await consumer.ensureGroup();
consumer.start();
const stopStats = startStatsPoller(redis, metrics);
const pruneTimer = setInterval(() => void pruneDeadConsumers(redis), 10 * 60_000);
pruneTimer.unref();

const metricsServer = await startMetricsServer(registry, config.metricsPort, async () => {
  await pool.query('SELECT 1');
  return (await redis.ping()) === 'PONG';
});
log.info({ consumer: consumer.name, metricsPort: config.metricsPort }, 'processor consuming');

onShutdown(log, [
  () => consumer.stop(),
  () => stopStats(),
  () => new Promise((r) => metricsServer.close(r)),
  () => blocking.quit(),
  () => redis.quit(),
  () => pool.end(),
]);
