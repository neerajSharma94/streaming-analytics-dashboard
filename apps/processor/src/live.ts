import type { Redis } from '@driftline/node-kit';
import { KEYS, type EnrichedEvent, type LiveDelta, type LiveTailEvent } from '@driftline/shared';

const LIVE_WINDOW_MS = 10 * 60_000;
const SAMPLE_SIZE = 25;

export function toTail(e: EnrichedEvent): LiveTailEvent {
  return {
    messageId: e.messageId,
    name: e.name,
    distinctId: e.distinctId,
    sessionId: e.sessionId,
    ts: e.ts,
    path: e.path,
    country: e.country,
    device: e.device,
    browser: e.browser,
    referrer: e.referrer,
  };
}

/**
 * After a batch commits, bump short-lived Redis counters (per-second counts,
 * per-minute HyperLogLog of users, per-minute top events) and publish one
 * delta per project for SSE fan-out. Only freshly inserted rows reach this
 * point, so a redelivered batch never inflates live numbers. Backfilled or
 * very late events update the database but not the "live" view.
 */
export class LivePublisher {
  constructor(
    private redis: Redis,
    private now: () => number = Date.now,
  ) {}

  async publish(inserted: readonly EnrichedEvent[]): Promise<void> {
    if (inserted.length === 0) return;
    const now = this.now();
    const byProject = new Map<number, EnrichedEvent[]>();
    for (const e of inserted) {
      let list = byProject.get(e.projectId);
      if (!list) byProject.set(e.projectId, (list = []));
      list.push(e);
    }

    const p = this.redis.pipeline();
    for (const [projectId, events] of byProject) {
      const perSecond = new Map<number, number>();
      const usersPerMinute = new Map<number, Set<string>>();
      const namesPerMinute = new Map<number, Map<string, number>>();
      const byName: Record<string, number> = {};
      for (const e of events) {
        byName[e.name] = (byName[e.name] ?? 0) + 1;
        if (e.ts < now - LIVE_WINDOW_MS) continue;
        const sec = Math.floor(e.ts / 1000);
        const min = Math.floor(e.ts / 60_000);
        perSecond.set(sec, (perSecond.get(sec) ?? 0) + 1);
        let users = usersPerMinute.get(min);
        if (!users) usersPerMinute.set(min, (users = new Set()));
        users.add(e.distinctId);
        let names = namesPerMinute.get(min);
        if (!names) namesPerMinute.set(min, (names = new Map()));
        names.set(e.name, (names.get(e.name) ?? 0) + 1);
      }
      for (const [sec, n] of perSecond) {
        const k = KEYS.liveSecond(projectId, sec);
        p.incrby(k, n);
        p.expire(k, 180);
      }
      for (const [min, users] of usersPerMinute) {
        const k = KEYS.liveUsersMinute(projectId, min);
        p.pfadd(k, ...users);
        p.expire(k, 900);
      }
      for (const [min, names] of namesPerMinute) {
        const k = `dl:live:${projectId}:n:${min}`;
        for (const [name, n] of names) p.hincrby(k, name, n);
        p.expire(k, 900);
      }
      const newest = [...events].sort((a, b) => b.ts - a.ts).slice(0, SAMPLE_SIZE);
      const delta: LiveDelta = {
        projectId,
        inserted: events.length,
        byName,
        sample: newest.map(toTail),
        at: now,
      };
      p.publish(KEYS.liveChannel(projectId), JSON.stringify(delta));
    }
    await p.exec();
  }
}
