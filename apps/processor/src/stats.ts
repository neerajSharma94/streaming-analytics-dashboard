import { readStreamStats, type Redis } from '@driftline/node-kit';
import { KEYS } from '@driftline/shared';
import type { ProcessorMetrics } from './metrics.js';

function field(arr: unknown[], name: string): unknown {
  return arr[arr.indexOf(name) + 1];
}

export function startStatsPoller(redis: Redis, metrics: ProcessorMetrics, intervalMs = 2000): () => void {
  const timer = setInterval(() => {
    readStreamStats(redis)
      .then((s) => {
        metrics.length.set(s.length);
        metrics.lag.set(s.lag);
        metrics.pending.set(s.pending);
        metrics.dlq.set(s.dlqLength);
      })
      .catch(() => undefined);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Remove consumers that have been idle for a long time and own nothing (old container names). */
export async function pruneDeadConsumers(redis: Redis, maxIdleMs = 3_600_000): Promise<string[]> {
  const removed: string[] = [];
  try {
    const cs = (await redis.xinfo('CONSUMERS', KEYS.ingestStream, KEYS.consumerGroup)) as unknown[][];
    for (const c of cs) {
      if (Number(field(c, 'pending')) === 0 && Number(field(c, 'idle')) > maxIdleMs) {
        const name = String(field(c, 'name'));
        await redis.xgroup('DELCONSUMER', KEYS.ingestStream, KEYS.consumerGroup, name);
        removed.push(name);
      }
    }
  } catch {
    // group may not exist yet
  }
  return removed;
}
