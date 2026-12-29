/// <reference lib="webworker" />
/**
 * Demo engine worker: runs the traffic generator, holds the simulated data
 * and answers analytics queries, so the page's main thread only renders.
 * Protocol: { id, fn, args } → { id, result } | { id, error }; live pushes
 * arrive as { type: 'live', pid, snapshot, tail } once a second.
 */
import * as Q from './queries';
import { SystemSim } from './system';
import { ProjectWorld, type IncidentWindow, type ProjectSpec } from './world';

declare const self: DedicatedWorkerGlobalScope;

export interface InitArgs {
  now: number;
  projects: ProjectSpec[];
  incidents: IncidentWindow[];
}

const worlds = new Map<number, ProjectWorld>();
const incidents: IncidentWindow[] = [];
let t0 = Date.now();
let system: SystemSim | null = null;
const subscribed = new Set<number>();
let resolveReady!: () => void;
const ready = new Promise<void>((r) => (resolveReady = r));
let resolveSample!: () => void;
const sampleReady = new Promise<void>((r) => (resolveSample = r));

function world(pid: number): ProjectWorld {
  let w = worlds.get(pid);
  if (!w) {
    // A project created in the demo: real schema, no traffic until someone sends events.
    w = new ProjectWorld({ id: pid, profile: 'storefront', rate: 0, seed: pid }, t0, () => incidents);
    w.buildRecent();
    for (const _ of w.buildSample()) {
      // empty
    }
    worlds.set(pid, w);
  }
  return w;
}

/** Short-TTL response cache, like the API's Redis cache: dashboards re-ask the same panels constantly. */
const cache = new Map<string, { at: number; value: unknown }>();
function cached<T>(key: string, ttlMs: number, fn: () => T): T {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < ttlMs) return hit.value as T;
  const value = fn();
  cache.set(key, { at: now, value });
  if (cache.size > 300) for (const [k, v] of cache) if (now - v.at > 60_000) cache.delete(k);
  return value;
}

type Args = Record<string, unknown> & { pid: number };

const handlers: Record<string, (a: Args) => unknown> = {
  overview: (a) => cached(`ov${JSON.stringify(a)}`, 5000, () => Q.overview(world(a.pid), a.from as number, a.to as number, Date.now())),
  timeseries: (a) => cached(`ts${JSON.stringify(a)}`, 5000, () => Q.timeseries(world(a.pid), a.params as Q.TimeseriesParams, Date.now())),
  breakdown: (a) => cached(`bd${JSON.stringify(a)}`, 5000, () => Q.breakdown(world(a.pid), a.params as Q.BreakdownParams, Date.now())),
  funnel: async (a) => {
    const p = a.params as Parameters<typeof Q.funnel>[1];
    const w = world(a.pid);
    if (p.from < w.rawFrom) await sampleReady;
    return cached(`fn${JSON.stringify(a)}`, 15_000, () => Q.funnel(w, p));
  },
  retention: async (a) => {
    const p = a.params as Parameters<typeof Q.retention>[1];
    const w = world(a.pid);
    if (p.from < w.rawFrom) await sampleReady;
    return cached(`rt${JSON.stringify(a)}`, 30_000, () => Q.retention(w, p));
  },
  eventNames: (a) => cached(`en${JSON.stringify(a)}`, 30_000, () => Q.eventNames(world(a.pid), a.from as number, a.to as number)),
  events: (a) => Q.listEvents(world(a.pid), a.params as Q.EventsParams),
  eventsCsv: (a) => Q.eventsCsv(world(a.pid), a.params as Q.EventsParams),
  sessions: (a) => Q.listSessions(world(a.pid), a.from as number, a.to as number, a.limit as number, a.distinctId as string | undefined),
  session: (a) => Q.sessionTimeline(world(a.pid), a.sessionId as string),
  live: (a) => Q.liveSnapshot(world(a.pid), Date.now()),
  ruleWindows: (a) => Q.ruleWindows(world(a.pid), a.rule as Parameters<typeof Q.ruleWindows>[1], a.now as number, a.minWindows as number | undefined),
  /** Window series for many evaluation times at once (replaying rules over history). */
  ruleWindowsAt: (a) => (a.nows as number[]).map((now) => Q.ruleWindows(world(a.pid), a.rule as Parameters<typeof Q.ruleWindows>[1], now).windows),
  // The visitor's own tab always holds a stream, even if this call beats its subscribe message.
  system: () => system!.snapshot(Date.now(), Math.max(1, subscribed.size)),
  incident: (a) => {
    incidents.push(a.incident as IncidentWindow);
    return { ok: true };
  },
  subscribe: (a) => {
    subscribed.clear();
    for (const p of a.pids as number[]) subscribed.add(p);
    publish(Date.now());
    return { ok: true };
  },
};

function publish(now: number): void {
  for (const pid of subscribed) {
    const w = worlds.get(pid);
    if (!w) continue;
    self.postMessage({ type: 'live', pid, snapshot: Q.liveSnapshot(w, now), tail: Q.takeTail(w) });
  }
}

async function init(a: InitArgs): Promise<void> {
  t0 = a.now;
  incidents.push(...a.incidents);
  for (const spec of a.projects) worlds.set(spec.id, new ProjectWorld(spec, t0, () => incidents));
  for (const w of worlds.values()) w.buildRecent();
  system = new SystemSim(() => [...worlds.values()], Date.now());
  resolveReady();

  setInterval(() => {
    const now = Date.now();
    for (const w of worlds.values()) w.tick(now);
  }, 100);
  setInterval(() => publish(Date.now()), 1000);
  setInterval(() => system?.sample(Date.now()), 5000);

  // The 30-day user sample: built in slices so queries keep flowing meanwhile.
  const builders = [...worlds.values()].map((w) => w.buildSample());
  for (const b of builders) {
    while (!b.next().done) await new Promise((r) => setTimeout(r, 0));
  }
  resolveSample();
}

self.onmessage = async (e: MessageEvent<{ id: number; fn: string; args: unknown }>) => {
  const { id, fn, args } = e.data;
  try {
    if (fn === 'init') {
      void init(args as InitArgs);
      await ready;
      self.postMessage({ id, result: { ok: true } });
      return;
    }
    await ready;
    const h = handlers[fn];
    if (!h) throw new Error(`unknown demo engine call: ${fn}`);
    self.postMessage({ id, result: await h(args as Args) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
