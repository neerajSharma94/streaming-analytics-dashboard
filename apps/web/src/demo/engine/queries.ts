/**
 * In-browser counterparts of apps/api/src/queries/*: same inputs, same
 * response shapes (shared types), answered from the demo world instead of
 * TimescaleDB. Where the API picks a continuous aggregate or raw rows, the
 * demo picks the aggregate arrays or the raw window the same way.
 */
import {
  bucketStart,
  funnelConversions,
  INTERVAL_MS,
  pctChange,
  windowize,
  windowsNeeded,
  type AlertRuleConfig,
  type BreakdownResponse,
  type BreakdownRow,
  type EventRow,
  type EventsPage,
  type FunnelResponse,
  type Interval,
  type LiveSnapshot,
  type LiveTailEvent,
  type RetentionCohort,
  type RetentionResponse,
  type Series,
  type SessionTimeline,
  type TimeseriesResponse,
} from '@driftline/shared';
import type { OverviewResponse, OverviewStats, SessionSummary } from '../../api/hooks';
import { DAY, E, MINUTE, NAMES, nameIndex, Recent, type Dim, type ProjectWorld } from './world';

export interface Filter {
  dimension: Dim;
  value: string;
}

export interface TimeseriesParams {
  from: number;
  to: number;
  interval: Interval;
  metric: 'events' | 'users' | 'sessions';
  events: string[];
  filter?: Filter | undefined;
  compare?: boolean;
}

export interface BreakdownParams {
  from: number;
  to: number;
  dimension: Dim | 'event';
  event?: string | undefined;
  filter?: Filter | undefined;
  limit: number;
}

export interface EventsParams {
  from: number;
  to: number;
  event?: string | undefined;
  distinctId?: string | undefined;
  filter?: Filter | undefined;
  cursor?: string | undefined;
  limit: number;
}

type RuleLike = Pick<AlertRuleConfig, 'metric' | 'windowMinutes' | 'condition'>;

const HOUR = 3_600_000;

// ─── Small helpers over the raw window ──────────────────────────────────────

/** Predicate over raw rows: optional event name and optional dimension filter. */
interface RawPredicate {
  nameIds: Set<number> | null;
  filterCol: { get(i: number): number } | null;
  filterValue: number;
  /** True when the predicate can never match (unknown name or value). */
  never: boolean;
}

function rawPredicate(w: ProjectWorld, names: readonly string[] | null, filter: Filter | undefined): RawPredicate {
  const r = w.recent;
  let never = false;
  let nameIds: Set<number> | null = null;
  if (names && names.length) {
    nameIds = new Set();
    for (const n of names) {
      const id = r.names.find(n);
      if (id !== undefined) nameIds.add(id);
    }
    if (nameIds.size === 0) never = true;
  }
  let filterCol = null;
  let filterValue = 0;
  if (filter) {
    filterCol = r.dimColumn(filter.dimension);
    const id = r.dims[filter.dimension].find(filter.value);
    if (id === undefined) never = true;
    else filterValue = id;
  }
  return { nameIds, filterCol, filterValue, never };
}

function matches(w: ProjectWorld, p: RawPredicate, i: number): boolean {
  if (p.nameIds && !p.nameIds.has(w.recent.name.get(i))) return false;
  if (p.filterCol && p.filterCol.get(i) !== p.filterValue) return false;
  return true;
}

/** Event columns for the aggregate arrays: null = all events. */
function columnsFor(names: readonly string[] | null): number[] | null {
  if (!names || names.length === 0) return null;
  return names.map(nameIndex).filter((e) => e >= 0);
}

/**
 * Model estimate of events matching a dimension filter in [from, to): the
 * aggregate count of each event name times the share of that name's events
 * carrying the value (measured on the raw window).
 */
function modelFiltered(w: ProjectWorld, from: number, to: number, cols: number[] | null, filter: Filter | undefined): number {
  if (!filter) return w.agg.sum('counts', from, to, cols);
  const id = w.recent.dims[filter.dimension].find(filter.value);
  if (id === undefined) return 0;
  const share = w.calibration.share[filter.dimension];
  let total = 0;
  for (let e = 0; e < E; e++) {
    if (cols && !cols.includes(e)) continue;
    const s = share[id * E + e] ?? 0;
    if (s > 0) total += w.agg.sum('counts', from, to, [e]) * s;
  }
  return total;
}

const ratioCache = new Map<string, { at: number; value: number }>();

/**
 * Distinct users per matching event for buckets of `bucketMs`, measured over
 * the raw window. Multiplying an aggregate count by it estimates distinct
 * users where only aggregates exist (exact distinct counts can't be summed).
 */
function usersPerEvent(w: ProjectWorld, p: RawPredicate, key: string, bucketMs: number, now: number): number {
  const cacheKey = `${w.spec.id}|${key}|${bucketMs}`;
  const hit = ratioCache.get(cacheKey);
  if (hit && now - hit.at < 60_000) return hit.value;
  const r = w.recent;
  const end = Math.floor(now / MINUTE) * MINUTE;
  const span = Math.min(bucketMs, end - w.rawFrom);
  const windows = Math.max(1, Math.min(48, Math.floor((end - w.rawFrom) / span)));
  let users = 0;
  let events = 0;
  for (let k = 0; k < windows; k++) {
    const to = end - k * span;
    const from = to - span;
    const seen = new Set<number>();
    for (let i = r.lowerBound(from), hi = r.lowerBound(to); i < hi; i++) {
      if (!matches(w, p, i)) continue;
      events++;
      seen.add(r.distinct.get(i));
    }
    users += seen.size;
  }
  const value = events > 0 ? users / events : 0.25;
  ratioCache.set(cacheKey, { at: now, value });
  return value;
}

/** Sample-to-full scale over [from, to): aggregate sessions ÷ sample sessions. */
function sampleScale(w: ProjectWorld, from: number, to: number): number {
  const s = w.sample;
  const lo = Math.max(from, s.from);
  if (to <= lo) return 0;
  let sampleSessions = 0;
  for (let i = 0; i < s.sStart.n; i++) {
    const t = s.sStart.get(i);
    if (t >= lo && t < to) sampleSessions++;
  }
  const full = w.agg.sum('sessions', lo, to);
  return sampleSessions > 0 ? full / sampleSessions : 0;
}

/** Distinct users per session over [from, to) in the 30-day sample (accounts for people coming back). */
function sampleUsersPerSession(w: ProjectWorld, from: number, to: number): number | null {
  const s = w.sample;
  const lo = Math.max(from, s.from);
  const seen = new Set<number>();
  let sessions = 0;
  for (let i = 0; i < s.sStart.n; i++) {
    const t = s.sStart.get(i);
    if (t < lo || t >= to) continue;
    sessions++;
    seen.add(s.sUser.get(i));
  }
  return sessions > 0 ? seen.size / sessions : null;
}

/** Recent sessions with start in [from, to) that have produced events, newest first (near-sorted input). */
function recentSessions(w: ProjectWorld, from: number, to: number, opts: { limit?: number; distinct?: number } = {}): number[] {
  const r = w.recent;
  const out: number[] = [];
  const cap = opts.limit === undefined ? Infinity : opts.limit + 400;
  for (let s = r.sStart.n - 1; s >= 0; s--) {
    const t = r.sStart.get(s);
    if (t < from - MINUTE) break;
    if (t < from || t >= to || r.sEvents.get(s) === 0) continue;
    if (opts.distinct !== undefined && r.sDistinct.get(s) !== opts.distinct) continue;
    out.push(s);
    if (out.length >= cap) break;
  }
  out.sort((a, b) => r.sStart.get(b) - r.sStart.get(a));
  return opts.limit === undefined ? out : out.slice(0, opts.limit);
}

// ─── Overview ───────────────────────────────────────────────────────────────

function visitors(w: ProjectWorld, from: number, to: number, sessions: number, now: number): number {
  if (from >= w.rawFrom) {
    const r = w.recent;
    const seen = new Set<number>();
    for (const s of recentSessions(w, from, to)) seen.add(r.sDistinct.get(s));
    return seen.size;
  }
  const span = to - from;
  let ratio: number | null = null;
  if (span > DAY && w.isSampleReady) ratio = sampleUsersPerSession(w, from, to);
  if (ratio === null) {
    const r = w.recent;
    const winFrom = Math.max(w.rawFrom, now - span);
    const ids = recentSessions(w, winFrom, now);
    const seen = new Set<number>();
    for (const s of ids) seen.add(r.sDistinct.get(s));
    ratio = ids.length > 0 ? seen.size / ids.length : 0.95;
  }
  return Math.round(sessions * ratio);
}

function stats(w: ProjectWorld, from: number, to: number, now: number): OverviewStats {
  const a = w.agg;
  const sessions = Math.round(a.sum('sessions', from, to));
  const bounces = a.sum('bounces', from, to);
  const dur = a.sum('dur', from, to);
  return {
    events: Math.round(a.sum('counts', from, to)),
    pageviews: Math.round(a.sum('counts', from, to, [0])),
    visitors: visitors(w, from, to, sessions, now),
    sessions,
    bounceRate: sessions > 0 ? Math.min(1, Math.max(0, bounces / sessions)) : null,
    avgSessionSeconds: sessions > 0 ? dur / sessions : null,
  };
}

export function overview(w: ProjectWorld, from: number, to: number, now: number): OverviewResponse {
  const span = to - from;
  const current = stats(w, from, to, now);
  const previous = stats(w, from - span, from, now);
  const keys = Object.keys(current) as (keyof OverviewStats)[];
  const change = Object.fromEntries(
    keys.map((k) => {
      const c = current[k];
      const p = previous[k];
      return [k, c === null || p === null ? null : pctChange(c, p)];
    }),
  ) as OverviewResponse['change'];
  return { current, previous, change };
}

// ─── Time series ────────────────────────────────────────────────────────────

function chooseSource(p: Pick<TimeseriesParams, 'metric' | 'filter' | 'interval'>): TimeseriesResponse['source'] {
  if (p.metric === 'sessions' || p.metric === 'users' || p.filter) return 'raw';
  return INTERVAL_MS[p.interval] >= INTERVAL_MS['1h'] ? 'events_1h' : 'events_1m';
}

function seriesValues(w: ProjectWorld, p: TimeseriesParams, name: string, axis: number[], step: number, now: number): number[] {
  const a = w.agg;
  if (p.metric === 'sessions') return axis.map((t) => Math.round(a.sum('sessions', t, t + step)));
  const names = name === 'all' ? null : [name];
  const cols = columnsFor(names);
  if (cols && cols.length === 0) return axis.map(() => 0);
  if (p.metric === 'events' && !p.filter) return axis.map((t) => Math.round(a.sum('counts', t, t + step, cols)));

  // Filtered counts and distinct users need raw rows inside the raw window.
  const pred = rawPredicate(w, names, p.filter);
  const r = w.recent;
  const out = new Array<number>(axis.length).fill(0);
  if (axis.length === 0 || pred.never) return out;
  const first = axis[0]!;
  const rawFromBucket = axis.findIndex((t) => t >= w.rawFrom);
  if (rawFromBucket >= 0) {
    const scanFrom = axis[rawFromBucket]!;
    const scanTo = axis[axis.length - 1]! + step;
    const sets = p.metric === 'users' ? new Map<number, Set<number>>() : null;
    for (let i = r.lowerBound(scanFrom), hi = r.lowerBound(scanTo); i < hi; i++) {
      if (!matches(w, pred, i)) continue;
      const b = Math.floor((r.ts.get(i) - first) / step);
      if (sets) {
        let s = sets.get(b);
        if (!s) sets.set(b, (s = new Set()));
        s.add(r.distinct.get(i));
      } else out[b]!++;
    }
    if (sets) for (const [b, s] of sets) out[b] = s.size;
  }
  // Buckets before the raw window: model estimates.
  const key = `${names?.join(',') ?? '*'}|${p.filter ? `${p.filter.dimension}:${p.filter.value}` : ''}`;
  const ratio = p.metric === 'users' ? usersPerEvent(w, pred, key, step, now) : 1;
  for (let b = 0; b < axis.length; b++) {
    const t = axis[b]!;
    if (t >= w.rawFrom) break;
    const modelTo = Math.min(t + step, w.rawFrom);
    if (p.metric === 'users') {
      out[b] = Math.round(modelFiltered(w, t, t + step, cols, p.filter) * ratio);
    } else {
      out[b] = Math.round(out[b]! + modelFiltered(w, t, modelTo, cols, p.filter));
    }
  }
  return out;
}

export function timeseries(w: ProjectWorld, p: TimeseriesParams, now: number): TimeseriesResponse {
  const step = INTERVAL_MS[p.interval];
  const from = bucketStart(p.from, p.interval);
  const to = p.to;
  const axis: number[] = [];
  for (let t = from; t < to; t += step) axis.push(t);
  const names = p.metric === 'sessions' ? ['sessions'] : p.events.length ? p.events : ['all'];
  const span = axis.length * step;
  const series: Series[] = names.map((name) => ({ name, values: seriesValues(w, p, name, axis, step, now) }));
  const previous = p.compare
    ? names.map((name) => ({
        name,
        values: seriesValues(
          w,
          p,
          name,
          axis.map((t) => t - span),
          step,
          now,
        ),
      }))
    : undefined;
  return { interval: p.interval, from, to, timestamps: axis, series, ...(previous ? { previous } : {}), source: chooseSource(p) };
}

// ─── Breakdown ──────────────────────────────────────────────────────────────

export function breakdown(w: ProjectWorld, p: BreakdownParams, now: number): BreakdownResponse {
  const r = w.recent;
  const isEvent = p.dimension === 'event';
  const eventFilter = p.event && !isEvent ? [p.event] : null;
  const pred = rawPredicate(w, eventFilter, p.filter);
  const keyOf = (i: number) => (isEvent ? r.name.get(i) : r.dimColumn(p.dimension as Dim).get(i));
  const label = (id: number): string => {
    if (isEvent) return r.names.value(id) ?? '(none)';
    return r.dims[p.dimension as Dim].value(id) ?? (p.dimension === 'referrer' ? '(direct)' : '(none)');
  };

  const events = new Map<number, number>();
  const users = new Map<number, Set<number>>();
  const scanRaw = (from: number, to: number) => {
    if (pred.never) return;
    for (let i = r.lowerBound(from), hi = r.lowerBound(to); i < hi; i++) {
      if (!matches(w, pred, i)) continue;
      const k = keyOf(i);
      events.set(k, (events.get(k) ?? 0) + 1);
      let s = users.get(k);
      if (!s) users.set(k, (s = new Set()));
      s.add(r.distinct.get(i));
    }
  };

  let rows: BreakdownRow[];
  if (p.from >= w.rawFrom) {
    // Inside the raw window: exact, to the minute.
    scanRaw(p.from, p.to);
    rows = [...events.entries()].map(([k, n]) => ({ key: label(k), events: n, users: users.get(k)?.size ?? 0 }));
  } else {
    // Longer ranges: hour-aligned like the rollups; raw rows where we have them, the model before that.
    const from = Math.floor(p.from / HOUR) * HOUR;
    const to = Math.ceil(p.to / HOUR) * HOUR;
    if (to > w.rawFrom) scanRaw(Math.max(from, w.rawFrom), to);
    const modelTo = Math.min(to, w.rawFrom);
    const cols = columnsFor(eventFilter);
    const totals = new Map<number, number>(events);
    if (isEvent) {
      for (let e = 0; e < E; e++) {
        const id = r.names.find(NAMES[e]!);
        if (id === undefined) continue;
        const n = modelFiltered(w, from, modelTo, [e], p.filter);
        if (n > 0) totals.set(id, (totals.get(id) ?? 0) + n);
      }
    } else {
      const dim = p.dimension as Dim;
      const share = w.calibration.share[dim];
      const perName = new Float64Array(E);
      for (let e = 0; e < E; e++) if (!cols || cols.includes(e)) perName[e] = modelFiltered(w, from, modelTo, [e], p.filter);
      const values = Math.min(r.dims[dim].size, share.length / E);
      for (let v = 0; v < values; v++) {
        let n = 0;
        for (let e = 0; e < E; e++) n += perName[e]! * (share[v * E + e] ?? 0);
        if (n > 0) totals.set(v, (totals.get(v) ?? 0) + n);
      }
    }
    // Distinct users: raw distinct per event in the last 24 h, scaled to the range (and damped for returning users).
    const day = new Map<number, { events: number; users: Set<number> }>();
    for (let i = r.lowerBound(Math.max(w.rawFrom, now - DAY)), hi = r.size; i < hi; i++) {
      if (!matches(w, pred, i)) continue;
      const k = keyOf(i);
      let d = day.get(k);
      if (!d) day.set(k, (d = { events: 0, users: new Set() }));
      d.events++;
      d.users.add(r.distinct.get(i));
    }
    let damp = 1;
    if (w.isSampleReady) {
      const long = sampleUsersPerSession(w, p.from, p.to);
      const short = sampleUsersPerSession(w, now - DAY, now);
      if (long !== null && short) damp = Math.min(1, long / short);
    }
    let dayUsers = 0;
    let dayEvents = 0;
    for (const d of day.values()) {
      dayUsers += d.users.size;
      dayEvents += d.events;
    }
    const fallback = dayEvents > 0 ? dayUsers / dayEvents : 0.3;
    rows = [...totals.entries()].map(([k, n]) => {
      const d = day.get(k);
      const perEvent = d && d.events > 0 ? d.users.size / d.events : fallback;
      return { key: label(k), events: Math.round(n), users: Math.round(n * perEvent * damp) };
    });
  }
  rows = rows.filter((row) => row.events > 0).sort((a, b) => b.events - a.events || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const totalEvents = rows.reduce((s, row) => s + row.events, 0);
  return { dimension: p.dimension, rows: rows.slice(0, p.limit), totalEvents, truncated: rows.length > p.limit };
}

// ─── Funnels and retention ──────────────────────────────────────────────────

interface EventTable {
  ts: Float64Array;
  name: Uint8Array;
  user: Uint32Array;
  lo: number;
  hi: number;
  nameId: (name: string) => number | undefined;
  scale: number;
}

function eventTable(w: ProjectWorld, from: number, to: number): EventTable {
  if (from >= w.rawFrom) {
    const r = w.recent;
    return {
      ts: r.ts.a,
      name: r.name.a,
      user: r.distinct.a,
      lo: r.lowerBound(from),
      hi: r.lowerBound(to),
      nameId: (n) => r.names.find(n),
      scale: 1,
    };
  }
  const s = w.sample;
  return {
    ts: s.ts.a,
    name: s.name.a,
    user: s.user.a,
    lo: s.lowerBound(from),
    hi: s.lowerBound(to),
    nameId: (n) => {
      const e = nameIndex(n);
      return e < 0 ? undefined : e;
    },
    scale: sampleScale(w, from, to),
  };
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  xs.sort((a, b) => a - b);
  const mid = (xs.length - 1) / 2;
  return (xs[Math.floor(mid)]! + xs[Math.ceil(mid)]!) / 2;
}

/**
 * Same semantics as the SQL funnel: step 1 is each user's first occurrence in
 * range; each next step is the first matching event after the previous step
 * and within the window of step 1. Events are scanned once in time order.
 */
export function funnel(w: ProjectWorld, p: { from: number; to: number; steps: string[]; windowMinutes: number }): FunnelResponse {
  const win = p.windowMinutes * MINUTE;
  const t = eventTable(w, p.from, p.to + win);
  const ids = p.steps.map((s) => t.nameId(s) ?? -1);
  const state = new Map<number, { t1: number; last: number; step: number }>();
  const reached = new Array<number>(ids.length).fill(0);
  const dts: number[][] = ids.map(() => []);
  for (let i = t.lo; i < t.hi; i++) {
    const n = t.name[i]!;
    const ts = t.ts[i]!;
    const u = t.user[i]!;
    const st = state.get(u);
    if (!st) {
      if (n === ids[0] && ts < p.to) {
        state.set(u, { t1: ts, last: ts, step: 1 });
        reached[0]!++;
      }
      continue;
    }
    if (st.step < ids.length && n === ids[st.step] && ts > st.last && ts <= st.t1 + win) {
      dts[st.step]!.push((ts - st.last) / 1000);
      reached[st.step]!++;
      st.last = ts;
      st.step++;
    }
  }
  const scale = t.scale;
  const steps = p.steps.map((event, i) => ({
    event,
    users: Math.round(reached[i]! * scale),
    medianSecondsFromPrevious: i === 0 ? null : median(dts[i]!),
  }));
  return { windowMinutes: p.windowMinutes, steps: funnelConversions(steps) };
}

const WEEK = 7 * DAY;
/** time_bucket('1 week') origin: Monday 2000-01-03. */
const WEEK_ORIGIN = Date.UTC(2000, 0, 3);

export function retention(
  w: ProjectWorld,
  p: { from: number; to: number; period: 'day' | 'week'; startEvent: string | null; returnEvent: string | null },
): RetentionResponse {
  const step = p.period === 'day' ? DAY : WEEK;
  const bucket = (ts: number) => (p.period === 'day' ? Math.floor(ts / DAY) * DAY : Math.floor((ts - WEEK_ORIGIN) / WEEK) * WEEK + WEEK_ORIGIN);
  const useRaw = p.from >= w.rawFrom;

  // Rows (ts, user) for "any activity" (session starts) or for one event.
  const rows = (event: string | null, fn: (ts: number, user: number) => void) => {
    if (event === null) {
      if (useRaw) {
        const r = w.recent;
        for (const s of recentSessions(w, p.from, p.to)) fn(r.sStart.get(s), r.sDistinct.get(s));
      } else {
        const s = w.sample;
        for (let i = 0; i < s.sStart.n; i++) {
          const ts = s.sStart.get(i);
          if (ts >= p.from && ts < p.to) fn(ts, s.sUser.get(i));
        }
      }
      return;
    }
    const t = eventTable(w, p.from, p.to);
    const id = t.nameId(event);
    if (id === undefined) return;
    for (let i = t.lo; i < t.hi; i++) if (t.name[i] === id) fn(t.ts[i]!, t.user[i]!);
  };

  const first = new Map<number, number>();
  rows(p.startEvent, (ts, u) => {
    const prev = first.get(u);
    if (prev === undefined || ts < prev) first.set(u, ts);
  });
  const cohortOf = new Map<number, number>();
  const sizes = new Map<number, number>();
  for (const [u, ts] of first) {
    const c = bucket(ts);
    cohortOf.set(u, c);
    sizes.set(c, (sizes.get(c) ?? 0) + 1);
  }
  const hits = new Set<number>();
  const counts = new Map<number, number[]>();
  rows(p.returnEvent, (ts, u) => {
    const c = cohortOf.get(u);
    if (c === undefined) return;
    const period = bucket(ts);
    if (period < c) return;
    const offset = Math.round((period - c) / step);
    const key = u * 1024 + offset;
    if (hits.has(key)) return;
    hits.add(key);
    let arr = counts.get(c);
    if (!arr) counts.set(c, (arr = []));
    arr[offset] = (arr[offset] ?? 0) + 1;
  });

  const scale = useRaw ? 1 : sampleScale(w, p.from, p.to);
  const cohorts: RetentionCohort[] = [...sizes.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, size]) => {
      const periods = Math.max(1, Math.ceil((p.to - start) / step));
      const raw = counts.get(start) ?? [];
      const retained = Array.from({ length: periods }, (_, i) => Math.round((raw[i] ?? 0) * scale));
      return { start, size: Math.round(size * scale), retained };
    });
  return { period: p.period, cohorts };
}

// ─── Explorer, sessions, event names ────────────────────────────────────────

export function eventNames(w: ProjectWorld, from: number, to: number): { name: string; count: number }[] {
  const hFrom = Math.floor(from / HOUR) * HOUR;
  const out: { name: string; count: number }[] = [];
  for (let e = 0; e < E; e++) {
    const count = Math.round(w.agg.sum('counts', hFrom, to, [e]));
    if (count > 0) out.push({ name: NAMES[e]!, count });
  }
  return out.sort((a, b) => b.count - a.count);
}

const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => atob(s.replace(/-/g, '+').replace(/_/g, '/'));

export function encodeCursor(ts: number, messageId: string): string {
  return b64(JSON.stringify([ts, messageId]));
}

export function decodeCursor(cursor: string): [number, string] | null {
  try {
    const v = JSON.parse(unb64(cursor)) as unknown;
    if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'string') return [v[0], v[1]];
  } catch {
    // fall through
  }
  return null;
}

/** Newest-first keyset pagination over the raw window. */
export function listEvents(w: ProjectWorld, p: EventsParams): EventsPage {
  const r = w.recent;
  const pred = rawPredicate(w, p.event ? [p.event] : null, p.filter);
  const distinct = p.distinctId ? r.distincts.find(p.distinctId) : null;
  const lo = r.lowerBound(p.from);
  let i = r.lowerBound(p.to) - 1;
  const c = p.cursor ? decodeCursor(p.cursor) : null;
  if (c) {
    // The keyset is (ts, row): the message id's last group is the row index.
    const row = Recent.rowFromMessageId(c[1]);
    if (row !== null) i = Math.min(i, row - 1);
  }
  const out: EventRow[] = [];
  let more = false;
  if (!pred.never && distinct !== undefined) {
    for (; i >= lo; i--) {
      if (!matches(w, pred, i)) continue;
      if (distinct !== null && r.distinct.get(i) !== distinct) continue;
      if (out.length === p.limit) {
        more = true;
        break;
      }
      out.push(r.eventRow(i));
    }
  }
  const last = out.at(-1);
  return { events: out, nextCursor: more && last ? encodeCursor(last.ts, last.messageId) : null };
}

/** RFC 4180 quoting with the same spreadsheet-formula guard as the API's CSV export. */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function eventsCsv(w: ProjectWorld, p: Omit<EventsParams, 'cursor' | 'limit'>): string {
  const lines = [['timestamp', 'event', 'distinct_id', 'session_id', 'path', 'referrer', 'country', 'device', 'browser', 'os', 'properties']];
  let cursor: string | undefined;
  let written = 0;
  do {
    const page = listEvents(w, { ...p, limit: 5000, cursor });
    for (const e of page.events) lines.push([new Date(e.ts).toISOString(), e.name, e.distinctId, e.sessionId, e.path, e.referrer, e.country, e.device, e.browser, e.os, e.properties] as never);
    written += page.events.length;
    cursor = page.nextCursor ?? undefined;
  } while (cursor && written < 100_000);
  return lines.map((l) => `${l.map(csvField).join(',')}\r\n`).join('');
}

export function listSessions(w: ProjectWorld, from: number, to: number, limit: number, distinctId?: string): SessionSummary[] {
  const r = w.recent;
  let distinct: number | undefined;
  if (distinctId) {
    distinct = r.distincts.find(distinctId);
    if (distinct === undefined) return [];
  }
  return recentSessions(w, from, to, { limit, ...(distinct !== undefined ? { distinct } : {}) }).map((s) => ({
    sessionId: r.sessionIds.value(s)!,
    distinctId: r.distincts.value(r.sDistinct.get(s))!,
    startedAt: r.sStart.get(s),
    durationSeconds: (r.sEnd.get(s) - r.sStart.get(s)) / 1000,
    events: r.sEvents.get(s),
    pageviews: r.sPageviews.get(s),
    entryPath: r.dims.path.value(r.sEntry.get(s)),
    exitPath: r.dims.path.value(r.sExit.get(s)),
    country: r.dims.country.value(r.sCountry.get(s)),
    device: r.dims.device.value(r.sDevice.get(s)),
    referrer: r.dims.referrer.value(r.sReferrer.get(s)),
  }));
}

export function sessionTimeline(w: ProjectWorld, sessionId: string): SessionTimeline | null {
  const r = w.recent;
  const s = r.sessionIds.find(sessionId);
  if (s === undefined || s >= r.sStart.n || r.sEvents.get(s) === 0) return null;
  const start = r.sStart.get(s);
  const end = r.sEnd.get(s);
  const events: EventRow[] = [];
  for (let i = r.lowerBound(start - MINUTE), hi = r.lowerBound(end + MINUTE + 1); i < hi && events.length < 1000; i++) {
    if (r.session.get(i) === s) events.push(r.eventRow(i));
  }
  return {
    sessionId,
    distinctId: r.distincts.value(r.sDistinct.get(s))!,
    startedAt: start,
    endedAt: end,
    country: r.dims.country.value(r.sCountry.get(s)),
    device: r.dims.device.value(r.sDevice.get(s)) ?? 'unknown',
    browser: r.dims.browser.value(r.sBrowser.get(s)) ?? 'Unknown',
    os: events[0]?.os ?? 'Unknown',
    referrer: r.dims.referrer.value(r.sReferrer.get(s)),
    events,
  };
}

// ─── Alerts ─────────────────────────────────────────────────────────────────

/**
 * Window values for a rule, oldest first, ending at the last complete minute
 * (same contract as packages/db fetchRuleWindows). Event counts come from the
 * per-minute aggregates; unique users from raw rows inside the raw window.
 */
export function ruleWindows(w: ProjectWorld, rule: RuleLike, now: number, minWindows = 0): { end: number; windows: number[] } {
  const end = Math.floor(now / MINUTE) * MINUTE;
  const n = Math.max(windowsNeeded(rule.condition), minWindows);
  const wms = rule.windowMinutes * MINUTE;
  const start = end - n * wms;
  const event = rule.metric.event;
  const cols = columnsFor(event ? [event] : null);
  if (cols && cols.length === 0) return { end, windows: new Array<number>(n).fill(0) };

  if (rule.metric.type === 'event_count') {
    const a = w.agg;
    const rows: { t: number; v: number }[] = [];
    for (let t = start; t < end; ) {
      // Whole hours before per-minute coverage come from the hourly array.
      if (t < a.minuteFrom && t % HOUR === 0 && t + HOUR <= end) {
        rows.push({ t, v: a.sum('counts', t, t + HOUR, cols) });
        t += HOUR;
      } else {
        rows.push({ t, v: a.sum('counts', t, t + MINUTE, cols) });
        t += MINUTE;
      }
    }
    return { end, windows: windowize(rows, end, rule.windowMinutes, n) };
  }

  const r = w.recent;
  const pred = rawPredicate(w, event ? [event] : null, undefined);
  const ratio = usersPerEvent(w, pred, `rule:${event ?? '*'}`, wms, now);
  const windows = new Array<number>(n).fill(0);
  for (let k = 0; k < n; k++) {
    const ws = start + k * wms;
    const we = ws + wms;
    if (ws >= w.rawFrom) {
      const seen = new Set<number>();
      if (!pred.never) for (let i = r.lowerBound(ws), hi = r.lowerBound(we); i < hi; i++) if (matches(w, pred, i)) seen.add(r.distinct.get(i));
      windows[k] = seen.size;
    } else {
      windows[k] = Math.round(w.agg.sum('counts', ws, we, cols) * ratio);
    }
  }
  return { end, windows };
}

// ─── Live ───────────────────────────────────────────────────────────────────

export function liveSnapshot(w: ProjectWorld, now: number): LiveSnapshot {
  const live = w.live;
  const lastSecond = Math.floor(now / 1000) - 1;
  const perSecond = Array.from({ length: 60 }, (_, i) => {
    const sec = lastSecond - 59 + i;
    const slot = sec & 255;
    return live.secKey[slot] === sec ? live.secCount[slot]! : 0;
  });
  const minute = Math.floor(now / MINUTE);
  const r = w.recent;
  const seen = new Set<number>();
  const since = (minute - 4) * MINUTE;
  for (let i = r.size - 1; i >= 0 && r.ts.get(i) >= since; i--) seen.add(r.distinct.get(i));
  const names = new Map<number, number>();
  for (const m of [minute, minute - 1]) for (const [k, v] of live.minuteNames.get(m) ?? []) names.set(k, (names.get(k) ?? 0) + v);
  const topEvents = [...names.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, count]) => ({ name: r.names.value(k)!, count }));
  return { projectId: w.spec.id, at: now, perSecond, eventsLastMinute: perSecond.reduce((a, b) => a + b, 0), activeUsers5m: seen.size, topEvents };
}

/** Tail events appended since the last call (oldest first), then cleared. */
export function takeTail(w: ProjectWorld): LiveTailEvent[] {
  const rows = w.live.tail.splice(0);
  return rows.map((i) => w.recent.tailEvent(i)).sort((a, b) => a.ts - b.ts);
}
