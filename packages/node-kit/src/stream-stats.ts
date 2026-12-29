import type { Redis } from 'ioredis';
import { KEYS } from '@driftline/shared';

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

/** Length, consumer-group lag, pending count and DLQ size, straight from Redis. */
export async function readStreamStats(redis: Redis): Promise<StreamStats> {
  const [length, dlqLength] = await Promise.all([redis.xlen(KEYS.ingestStream), redis.xlen(KEYS.deadLetterStream)]);
  let lag = Number(length);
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
    }
  } catch {
    // stream not created yet
  }
  return { length: Number(length), lag, pending, dlqLength: Number(dlqLength), consumers };
}
