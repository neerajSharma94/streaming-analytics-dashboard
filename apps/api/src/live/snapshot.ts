import type { Redis } from '@driftline/node-kit';
import { KEYS, type LiveSnapshot } from '@driftline/shared';

/**
 * Live numbers come from short-lived Redis keys the processor maintains, not
 * from SQL: 60 per-second counters (one MGET), a PFCOUNT across five
 * per-minute HyperLogLogs (union of distinct users in ~0.8% error), and
 * per-minute event-name hashes.
 */
export async function readLiveSnapshot(redis: Redis, projectId: number, now = Date.now()): Promise<LiveSnapshot> {
  // The current second is still filling; show the 60 complete seconds before it.
  const lastSecond = Math.floor(now / 1000) - 1;
  const secKeys = Array.from({ length: 60 }, (_, i) => KEYS.liveSecond(projectId, lastSecond - 59 + i));
  const minute = Math.floor(now / 60_000);
  const userKeys = Array.from({ length: 5 }, (_, i) => KEYS.liveUsersMinute(projectId, minute - i));
  const [counts, users, cur, prev] = await Promise.all([
    redis.mget(...secKeys),
    redis.pfcount(...userKeys),
    redis.hgetall(`dl:live:${projectId}:n:${minute}`),
    redis.hgetall(`dl:live:${projectId}:n:${minute - 1}`),
  ]);
  const perSecond = counts.map((c) => (c === null ? 0 : Number(c)));
  const names = new Map<string, number>();
  for (const h of [cur, prev]) for (const [k, v] of Object.entries(h)) names.set(k, (names.get(k) ?? 0) + Number(v));
  const topEvents = [...names.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([name, count]) => ({ name, count }));
  return {
    projectId,
    at: now,
    perSecond,
    eventsLastMinute: perSecond.reduce((a, b) => a + b, 0),
    activeUsers5m: users,
    topEvents,
  };
}
