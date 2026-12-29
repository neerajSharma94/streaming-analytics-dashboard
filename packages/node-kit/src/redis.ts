import { Redis } from 'ioredis';

export { Redis };
export const DEFAULT_REDIS_URL = 'redis://localhost:6382';

export function createRedis(name: string, url = process.env.REDIS_URL ?? DEFAULT_REDIS_URL): Redis {
  return new Redis(url, {
    connectionName: `driftline:${name}`,
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
  });
}

/** A connection for blocking commands (XREADGROUP BLOCK) or SUBSCRIBE: never share it. */
export function createBlockingRedis(name: string, url = process.env.REDIS_URL ?? DEFAULT_REDIS_URL): Redis {
  return new Redis(url, { connectionName: `driftline:${name}`, maxRetriesPerRequest: null });
}
