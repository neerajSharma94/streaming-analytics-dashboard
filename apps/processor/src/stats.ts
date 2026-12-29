import type { Redis } from '@driftline/node-kit';
import { KEYS } from '@driftline/shared';
import type { ProcessorMetrics } from './metrics.js';

export interface StreamStats {
  length: number;
  lag: number;
  pending: number;
  dlqLength: number;
  consumers: { name: string; pending: number; idleMs: number }[];
}

function field(arr: unknown[], name: string): unknown {
  return arr[arr.indexOf(name) + 1];
}

export async function readStreamStats(redis: Redis): Promise<StreamStats> {
  const [length, dlqLength] = await Promise.all([redis.xlen(KEYS.ingestStream), redis.xlen(KEYS.deadLetterStream)]);
  let lag = 0;
  let pending = 0;
  let consumers: StreamStats['consumers'] = [];
  try {
    const groups = (await redis.xinfo('GROUPS', KEYS.ingestStream)) as unknown[][];
    const g = groups.find((x) => field(x, 'name') === KEYS.consumerGroup);
    if (g) {
      const l = field(g, 'lag');
      lag = l === null || l === undefined ? Number(length) : Number(l);
      pending = Number(field(g, 'pending'));
      const cs = (await redis.xinfo('CONSUMERS', KEYS.ingestStream, KEYS.consumerGroup)) as unknown[][];
      consumers = cs.map((c) => ({
        name: String(field(c, 'name')),
        pending: Number(field(c, 'pending')),
        idleMs: Number(field(c, 'idle')),
      }));
    } else lag = Number(length);
  } catch {
    // stream not created yet
  }
  return { length: Number(length), lag, pending, dlqLength: Number(dlqLength), consumers };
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
