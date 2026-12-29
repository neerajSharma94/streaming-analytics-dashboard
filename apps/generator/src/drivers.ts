import type { Sender } from './sender.js';
import { diurnalFactor } from './model.js';
import type { Rng } from './random.js';
import type { SimEvent, Simulator } from './sim.js';

export interface Target {
  key: string;
  sim: Simulator;
  /** Peak events/sec for this project (diurnal curve scales it down at night). */
  rate: number;
}

/** Min-heap of scheduled events keyed by timestamp. */
class EventHeap {
  private items: { ts: number; key: string; e: SimEvent }[] = [];
  get size(): number {
    return this.items.length;
  }
  push(item: { ts: number; key: string; e: SimEvent }): void {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.ts <= a[i]!.ts) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  peek(): { ts: number; key: string; e: SimEvent } | undefined {
    return this.items[0];
  }
  pop(): { ts: number; key: string; e: SimEvent } | undefined {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.ts < a[m]!.ts) m = l;
        if (r < a.length && a[r]!.ts < a[m]!.ts) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Real-time mode: sessions start as a Poisson process whose rate follows the
 * diurnal curve (and any active incident); each session's events are
 * scheduled at their own future timestamps and emitted when that moment comes,
 * so the live tail looks like real people browsing.
 */
export function runRealtime(
  targets: Target[],
  sender: Sender,
  rng: Rng,
  opts: { tickMs?: number; until?: number; onTick?: () => void } = {},
): { stop: () => void; done: Promise<void> } {
  const tickMs = opts.tickMs ?? 100;
  const heap = new EventHeap();
  let timer: NodeJS.Timeout | undefined;
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));

  const tick = () => {
    const now = Date.now();
    for (const t of targets) {
      const incident = t.sim.activeIncident(now);
      const factor = diurnalFactor(now) * (incident?.type === 'spike' ? incident.factor : 1) * (incident?.type === 'outage' ? 0.35 : 1);
      const sessionsPerSec = (t.rate * factor) / Math.max(1, t.sim.avgEventsPerSession);
      const n = rng.poisson((sessionsPerSec * tickMs) / 1000);
      for (let i = 0; i < n; i++) {
        for (const e of t.sim.session(now + Math.floor(rng.next() * tickMs))) heap.push({ ts: e.ts, key: t.key, e });
      }
    }
    while (heap.size > 0 && heap.peek()!.ts <= now) {
      const item = heap.pop()!;
      sender.add(item.key, { ...item.e.event, timestamp: item.ts });
    }
    opts.onTick?.();
    if (opts.until !== undefined && now >= opts.until) {
      resolveDone();
      return;
    }
    timer = setTimeout(tick, tickMs);
  };
  tick();
  return {
    stop: () => {
      if (timer) clearTimeout(timer);
      resolveDone();
    },
    done,
  };
}

/**
 * Backfill mode: walk simulated time from `from` to `to` minute by minute,
 * generating that minute's sessions with historical timestamps and sending
 * them as fast as ingest accepts (it pushes back with 429/503 when the
 * pipeline is saturated). Events that would land in the future are dropped.
 */
export async function runBackfill(
  targets: (Target & { backfillRate: number })[],
  sender: Sender,
  rng: Rng,
  from: number,
  to: number,
  onProgress?: (fraction: number) => void,
): Promise<number> {
  let generated = 0;
  const total = to - from;
  let lastReport = 0;
  for (let t = from; t < to; t += 60_000) {
    for (const target of targets) {
      const perMinute = (target.backfillRate * 60 * diurnalFactor(t) * (0.9 + 0.2 * rng.next())) / Math.max(1, target.sim.avgEventsPerSession);
      const n = rng.poisson(perMinute);
      for (let i = 0; i < n; i++) {
        for (const e of target.sim.session(t + Math.floor(rng.next() * 60_000))) {
          if (e.ts >= to) continue;
          sender.add(target.key, { ...e.event, timestamp: e.ts });
          generated++;
        }
      }
    }
    await sender.ready();
    if (onProgress && t - lastReport > total / 50) {
      lastReport = t;
      onProgress((t - from) / total);
    }
  }
  await sender.drain();
  return generated;
}
