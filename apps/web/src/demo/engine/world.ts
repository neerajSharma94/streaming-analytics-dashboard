/**
 * The demo's simulated "database", built in a Web Worker from the real traffic
 * generator (apps/generator) and the real ingest enrichment (packages/shared).
 *
 * Three tiers, each sized for what it answers:
 *
 * - Aggregates: per-minute (last 31 days) and per-hour (last 181 days) counts
 *   per event name, plus session starts, bounces and durations. Like the
 *   events_1m / events_1h continuous aggregates. Everything before the raw
 *   window is synthesised from the traffic model (diurnal curve × rate, with
 *   per-session event mixes calibrated on simulated sessions), so 30 days of
 *   history cost milliseconds, not millions of rows.
 * - Recent: every event of the last 24 hours and everything live, generated
 *   session by session by the real Simulator and enriched exactly like
 *   ingest does. Feeds the explorer, sessions and replay, live counters, and
 *   exact short-range breakdowns. Its counts flow into the aggregates.
 * - Sample: a 1-in-10 simulation of the same site over 30 days (its own user
 *   pool, so people come back on later days). Funnels and retention over long
 *   ranges run on it and are scaled up to the aggregate session count.
 */
import { clientEventSchema, enrichEvent, IDENTIFY_EVENT, PAGEVIEW_EVENT, type EnrichedEvent, type LiveTailEvent, type ParsedClientEvent } from '@driftline/shared';
import { diurnalFactor, PROFILES } from '../../../../generator/src/model';
import { Rng } from '../../../../generator/src/random';
import { Simulator, type Incident, type SimEvent } from '../../../../generator/src/sim';
import { f64, Heap, Interner, lowerBound, u16, u32, u8, type Column } from './columns';

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

/** Every event name the simulator emits; aggregates keep one column per name. */
export const NAMES = [
  PAGEVIEW_EVENT,
  'view_product',
  'add_to_cart',
  'checkout_started',
  'checkout_error',
  'purchase',
  'search',
  'signup',
  IDENTIFY_EVENT,
  'copy_code',
  'feedback',
] as const;
export const E = NAMES.length;
const NAME_INDEX = new Map<string, number>(NAMES.map((n, i) => [n, i]));
export const nameIndex = (name: string): number => NAME_INDEX.get(name) ?? -1;

/** One in SAMPLE_K sessions is simulated for the 30-day user-level sample. */
export const SAMPLE_K = 10;
const RAW_HOURS = 24;
const SAMPLE_DAYS = 30;
const MINUTE_DAYS = 31;
const HOUR_DAYS = 181;
/** Room to keep counting live traffic in an open tab. */
const FUTURE_DAYS = 7;
/** Sessions that started this long before the raw window still contribute events to it. */
const PREROLL = 30 * MINUTE;
/** Users already in the full-rate simulator's pool when it starts. */
const WARM_USERS = 120_000;

export const DIMS = ['path', 'referrer', 'country', 'device', 'browser', 'os'] as const;
export type Dim = (typeof DIMS)[number];

export interface IncidentWindow {
  projectId: number;
  type: Incident['type'];
  start: number;
  until: number;
  factor: number;
}

export interface ProjectSpec {
  id: number;
  profile: keyof typeof PROFILES;
  /** Peak events per second (the generator's --rate × the project's share). */
  rate: number;
  seed: number;
}

/** Traffic multiplier an incident applies on top of the diurnal curve (as in the generator's realtime driver). */
export function incidentFactor(i: Pick<Incident, 'type' | 'factor'> | null): number {
  if (!i) return 1;
  return i.type === 'spike' ? i.factor : i.type === 'outage' ? 0.35 : 1;
}

/** Poisson sample: Knuth for small λ, normal approximation above. */
function poisson(rng: Rng, lambda: number): number {
  if (lambda <= 0) return 0;
  if (lambda > 12) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * rng.normal()));
  return rng.poisson(lambda);
}

// ─── Aggregates ─────────────────────────────────────────────────────────────

export class Aggregates {
  /** Epoch minute of the first per-minute bucket (hour aligned). */
  readonly mStart: number;
  readonly minutes: number;
  /** Epoch hour of the first per-hour bucket. */
  readonly hStart: number;
  readonly hours: number;
  readonly mCounts: Float32Array;
  readonly mSessions: Float32Array;
  readonly mBounces: Float32Array;
  readonly mDur: Float32Array;
  readonly hCounts: Float32Array;
  readonly hSessions: Float32Array;
  readonly hBounces: Float32Array;
  readonly hDur: Float32Array;

  constructor(t0: number) {
    this.hStart = Math.floor((t0 - HOUR_DAYS * DAY) / HOUR);
    this.mStart = Math.floor((t0 - MINUTE_DAYS * DAY) / HOUR) * 60;
    this.minutes = (MINUTE_DAYS + FUTURE_DAYS + 1) * 1440;
    this.hours = this.mStart / 60 - this.hStart + this.minutes / 60;
    this.mCounts = new Float32Array(this.minutes * E);
    this.mSessions = new Float32Array(this.minutes);
    this.mBounces = new Float32Array(this.minutes);
    this.mDur = new Float32Array(this.minutes);
    this.hCounts = new Float32Array(this.hours * E);
    this.hSessions = new Float32Array(this.hours);
    this.hBounces = new Float32Array(this.hours);
    this.hDur = new Float32Array(this.hours);
  }

  /** Earliest timestamp with per-minute resolution. */
  get minuteFrom(): number {
    return this.mStart * MINUTE;
  }

  get from(): number {
    return this.hStart * HOUR;
  }

  addEvent(ts: number, e: number, n = 1): void {
    if (e < 0) return;
    const m = Math.floor(ts / MINUTE) - this.mStart;
    if (m >= 0 && m < this.minutes) this.mCounts[m * E + e]! += n;
    const h = Math.floor(ts / HOUR) - this.hStart;
    if (h >= 0 && h < this.hours) this.hCounts[h * E + e]! += n;
  }

  addSession(ts: number, sessions: number, bounces: number, durSeconds: number): void {
    const m = Math.floor(ts / MINUTE) - this.mStart;
    if (m >= 0 && m < this.minutes) {
      this.mSessions[m]! += sessions;
      this.mBounces[m]! += bounces;
      this.mDur[m]! += durSeconds;
    }
    const h = Math.floor(ts / HOUR) - this.hStart;
    if (h >= 0 && h < this.hours) {
      this.hSessions[h]! += sessions;
      this.hBounces[h]! += bounces;
      this.hDur[h]! += durSeconds;
    }
  }

  /**
   * Sum over buckets whose start lies in [from, to). Per-minute where we have
   * it; before that, hourly totals (prorated for partial hours).
   * `cols` selects event columns (null = all) for the count arrays.
   */
  sum(kind: 'counts' | 'sessions' | 'bounces' | 'dur', from: number, to: number, cols: readonly number[] | null = null): number {
    const m0 = Math.ceil(from / MINUTE);
    const m1 = Math.ceil(to / MINUTE);
    const stride = kind === 'counts' ? E : 1;
    const mArr = kind === 'counts' ? this.mCounts : kind === 'sessions' ? this.mSessions : kind === 'bounces' ? this.mBounces : this.mDur;
    const hArr = kind === 'counts' ? this.hCounts : kind === 'sessions' ? this.hSessions : kind === 'bounces' ? this.hBounces : this.hDur;
    const read = (arr: Float32Array, i: number): number => {
      if (stride === 1) return arr[i]!;
      let s = 0;
      const base = i * stride;
      if (cols) for (const c of cols) s += arr[base + c]!;
      else for (let c = 0; c < stride; c++) s += arr[base + c]!;
      return s;
    };
    let total = 0;
    const lo = Math.max(m0, this.mStart);
    const hi = Math.min(m1, this.mStart + this.minutes);
    // Whole hours inside the minute range read the hourly array (60× fewer reads).
    let m = lo;
    while (m < hi) {
      if (m % 60 === 0 && m + 60 <= hi) {
        const h = m / 60 - this.hStart;
        if (h >= 0 && h < this.hours) total += read(hArr, h);
        m += 60;
      } else {
        total += read(mArr, m - this.mStart);
        m++;
      }
    }
    if (m0 < this.mStart) {
      const end = Math.min(m1, this.mStart);
      for (let h = Math.floor(m0 / 60); h * 60 < end; h++) {
        const hi2 = h - this.hStart;
        if (hi2 < 0 || hi2 >= this.hours) continue;
        const overlap = (Math.min(end, h * 60 + 60) - Math.max(m0, h * 60)) / 60;
        if (overlap > 0) total += read(hArr, hi2) * overlap;
      }
    }
    return total;
  }
}

// ─── Recent: full-fidelity raw events ───────────────────────────────────────

export class Recent {
  readonly ts = f64(1 << 17);
  readonly name = u8(1 << 17);
  readonly distinct = u32(1 << 17);
  readonly session = u32(1 << 17);
  readonly path = u16(1 << 17);
  readonly referrer = u16(1 << 17);
  readonly country = u8(1 << 17);
  readonly device = u8(1 << 17);
  readonly browser = u8(1 << 17);
  readonly os = u8(1 << 17);
  readonly props: (Record<string, unknown> | null)[] = [];

  readonly names = new Interner();
  readonly distincts = new Interner();
  readonly sessionIds = new Interner();
  readonly dims: Record<Dim, Interner> = {
    path: new Interner(true),
    referrer: new Interner(true),
    country: new Interner(true),
    device: new Interner(),
    browser: new Interner(),
    os: new Interner(),
  };

  // Sessions, indexed by sessionIds id.
  readonly sStart = f64();
  readonly sEnd = f64();
  readonly sDistinct = u32();
  readonly sEvents = u32();
  readonly sPageviews = u32();
  readonly sEntry = u16();
  readonly sExit = u16();
  readonly sCountry = u8();
  readonly sDevice = u8();
  readonly sBrowser = u8();
  readonly sReferrer = u16();
  /** 1 when the session's start falls in the raw window (so it is counted in the aggregates). */
  readonly sCounted = u8();

  constructor(readonly projectId: number) {}

  get size(): number {
    return this.ts.n;
  }

  dimColumn(d: Dim): Column<Uint8Array> | Column<Uint16Array> {
    switch (d) {
      case 'path':
        return this.path;
      case 'referrer':
        return this.referrer;
      case 'country':
        return this.country;
      case 'device':
        return this.device;
      case 'browser':
        return this.browser;
      case 'os':
        return this.os;
    }
  }

  /** A stable, UUID-shaped message id whose last group is the row index (used by the keyset cursor). */
  messageId(i: number): string {
    let h = (Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(this.projectId, 0x85ebca6b)) >>> 0;
    const hex = (n: number, len: number) => (n >>> 0).toString(16).padStart(len, '0').slice(-len);
    const a = hex(h, 8);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
    const b = hex(h, 4);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0;
    return `${a}-${b}-4${hex(h, 3)}-${'89ab'[h & 3]}${hex(h >>> 4, 3)}-${i.toString(16).padStart(12, '0')}`;
  }

  static rowFromMessageId(id: string): number | null {
    const last = id.split('-')[4];
    if (!last || !/^[0-9a-f]{12}$/.test(last)) return null;
    return parseInt(last, 16);
  }

  tailEvent(i: number): LiveTailEvent {
    return {
      messageId: this.messageId(i),
      name: this.names.value(this.name.get(i))!,
      distinctId: this.distincts.value(this.distinct.get(i))!,
      sessionId: this.sessionIds.value(this.session.get(i)),
      ts: this.ts.get(i),
      path: this.dims.path.value(this.path.get(i)),
      country: this.dims.country.value(this.country.get(i)),
      device: this.dims.device.value(this.device.get(i)) ?? 'unknown',
      browser: this.dims.browser.value(this.browser.get(i)) ?? 'Unknown',
      referrer: this.dims.referrer.value(this.referrer.get(i)),
    };
  }

  eventRow(i: number) {
    return { ...this.tailEvent(i), properties: this.props[i] ?? {}, os: this.dims.os.value(this.os.get(i)) ?? 'Unknown' };
  }

  lowerBound(ts: number): number {
    return lowerBound(this.ts, ts);
  }
}

// ─── Sample: user-level history at 1/SAMPLE_K ───────────────────────────────

export class Sample {
  readonly ts = f64(1 << 16);
  readonly name = u8(1 << 16);
  readonly user = u32(1 << 16);
  readonly users = new Interner();
  readonly sStart = f64(1 << 14);
  readonly sUser = u32(1 << 14);
  from = 0;

  lowerBound(ts: number): number {
    return lowerBound(this.ts, ts);
  }
}

// ─── Driving the simulator ──────────────────────────────────────────────────

interface Sink {
  session(events: SimEvent[]): void;
  event(e: SimEvent): void;
}

/**
 * Feeds one Simulator through time. Session starts are a Poisson process
 * whose rate follows the diurnal curve (as in the generator's backfill and
 * realtime drivers); each session's events are queued at their own
 * timestamps and released as the clock passes them. History and live mode
 * share the queue, so sessions that straddle "now" carry on seamlessly.
 */
class Source {
  readonly heap = new Heap<SimEvent>();
  cursor: number;
  /** Sessions generated during an errors incident: the simulator already gave them its 60% failure rate. */
  private failing = new Set<string>();

  constructor(
    readonly sim: Simulator,
    readonly rng: Rng,
    readonly rate: number,
    private sink: Sink,
    start: number,
    private incidents: () => IncidentWindow[],
    private projectId: number,
  ) {
    this.cursor = start;
  }

  private incidentAt(t: number): IncidentWindow | null {
    for (const i of this.incidents()) if (i.projectId === this.projectId && t >= i.start && t < i.until) return i;
    return null;
  }

  /** Generate sessions starting in [cursor, to). `jitter` adds the backfill's ±10% per-minute noise. */
  generate(to: number, jitter: boolean): void {
    while (this.cursor < to) {
      const from = this.cursor;
      // Chunks stop at minute and incident edges, so a rebuilt history matches what live mode produced.
      let end = Math.min(to, (Math.floor(from / MINUTE) + 1) * MINUTE);
      for (const i of this.incidents()) {
        if (i.projectId !== this.projectId) continue;
        if (i.start > from && i.start < end) end = i.start;
        if (i.until > from && i.until < end) end = i.until;
      }
      const incident = this.incidentAt(from);
      this.sim.incident = incident ? { type: incident.type, until: incident.until, factor: incident.factor } : null;
      const perSecond = (this.rate * diurnalFactor(from) * incidentFactor(incident) * (jitter ? 0.9 + 0.2 * this.rng.next() : 1)) / Math.max(1, this.sim.avgEventsPerSession);
      const n = poisson(this.rng, (perSecond * (end - from)) / 1000);
      for (let i = 0; i < n; i++) {
        const events = this.sim.session(from + Math.floor(this.rng.next() * (end - from)));
        if (events.length === 0) continue;
        if (incident?.type === 'errors' && events[0]!.event.sessionId) this.failing.add(events[0]!.event.sessionId);
        this.sink.session(events);
        for (const e of events) this.heap.push(e);
      }
      this.cursor = end;
    }
  }

  /** Release queued events with ts < until, oldest first. */
  drain(until: number): void {
    while (this.heap.size > 0 && this.heap.peek()!.ts < until) {
      const e = this.heap.pop()!;
      this.sink.event(e);
      this.failInFlightCheckout(e);
    }
  }

  /**
   * The simulator decides a session's checkout errors when the session starts, so on
   * its own an errors incident only reaches checkouts a few minutes later. Sessions
   * already under way when it began fail at the same rate here, so the 5-minute
   * incident shows up straight away.
   */
  private failInFlightCheckout(e: SimEvent): void {
    const ev = e.event;
    if (ev.type !== 'track' || ev.event !== 'checkout_started' || !ev.sessionId || this.failing.has(ev.sessionId)) return;
    if (this.incidentAt(e.ts)?.type !== 'errors' || !this.rng.chance(0.59)) return;
    const code = this.rng.pick(['card_declined', 'gateway_timeout', 'address_invalid']);
    this.heap.push({ ts: e.ts + Math.round(this.rng.lognormal(6, 0.5) * 1000), event: { ...ev, event: 'checkout_error', properties: { code } } });
  }
}

export const NO_SESSION = 0xffffffff;

const distinctOf = (e: SimEvent): string => e.event.userId ?? e.event.anonymousId ?? 'unknown';
const nameOf = (e: SimEvent): string => (e.event.type === 'page' ? PAGEVIEW_EVENT : e.event.type === 'identify' ? IDENTIFY_EVENT : (e.event.event ?? 'unknown'));

export interface Calibration {
  /** Mean events of each name per session. */
  perSession: Float64Array;
  eventsPerSession: number;
  bounce: number;
  durSeconds: number;
  /** share[dim][valueId * E + e] = P(dimension value | event name), measured on raw events. */
  share: Record<Dim, Float64Array>;
}

export interface LiveSink {
  /** Rows appended to Recent since the last live publish (for the tail). */
  tail: number[];
  /** Per-second event counts, ring indexed by epoch second. */
  secCount: Float64Array;
  secKey: Float64Array;
  /** Event-name counts for the current and previous minute. */
  minuteNames: Map<number, Map<number, number>>;
}

// ─── A project ──────────────────────────────────────────────────────────────

export class ProjectWorld {
  readonly agg: Aggregates;
  readonly recent: Recent;
  readonly sample = new Sample();
  /** Start of the raw window (hour aligned). Everything at or after it is real simulated events. */
  readonly rawFrom: number;
  calibration!: Calibration;
  readonly live: LiveSink = { tail: [], secCount: new Float64Array(256), secKey: new Float64Array(256), minuteNames: new Map() };
  /** Raw events rejected by validation (counted for system health). */
  rejected = 0;
  private recentSource: Source;
  private sampleSource: Source;
  private sampleReady = false;
  private liveMode = false;

  constructor(
    readonly spec: ProjectSpec,
    readonly t0: number,
    private incidents: () => IncidentWindow[],
  ) {
    this.agg = new Aggregates(t0);
    this.recent = new Recent(spec.id);
    this.rawFrom = Math.floor((t0 - RAW_HOURS * HOUR) / HOUR) * HOUR;
    const profile = PROFILES[spec.profile];
    const rngC = new Rng(spec.seed);
    const simC = new Simulator(profile, rngC);
    // The full-rate simulation starts a day back; give it the remembered users a
    // site that has been running for weeks would have (the generator's pool cap).
    if (spec.rate > 0) simC.warmUp(Math.round(WARM_USERS * Math.min(1, spec.rate / 2)), this.rawFrom - PREROLL);
    this.recentSource = new Source(
      simC,
      rngC,
      spec.rate,
      { session: (ev) => this.onRecentSession(ev), event: (e) => this.onRecentEvent(e) },
      this.rawFrom - PREROLL,
      incidents,
      spec.id,
    );
    const rngB = new Rng(spec.seed ^ 0x5bd1e995);
    this.sample.from = Math.floor((t0 - SAMPLE_DAYS * DAY) / HOUR) * HOUR;
    this.sampleSource = new Source(
      new Simulator(profile, rngB),
      rngB,
      spec.rate / SAMPLE_K,
      { session: (ev) => this.onSampleSession(ev), event: (e) => this.onSampleEvent(e) },
      this.sample.from,
      incidents,
      spec.id,
    );
  }

  get isSampleReady(): boolean {
    return this.sampleReady;
  }

  /** Raw window + calibration + synthesised history. Fast (a few hundred ms for both demo projects). */
  buildRecent(): void {
    const src = this.recentSource;
    for (let t = src.cursor; t < this.t0; t = Math.min(this.t0, t + MINUTE)) {
      src.generate(Math.min(this.t0, t + MINUTE), true);
      src.drain(Math.min(this.t0, t + MINUTE));
    }
    this.calibrate();
    this.synthesiseHistory();
  }

  /** The 30-day user-level sample, generated in day-sized slices so the worker stays responsive. */
  *buildSample(): Generator<void> {
    const src = this.sampleSource;
    while (src.cursor < this.t0) {
      const to = Math.min(this.t0, src.cursor + 12 * HOUR);
      for (let t = src.cursor; t < to; t = Math.min(to, t + MINUTE)) {
        src.generate(Math.min(to, t + MINUTE), true);
        src.drain(Math.min(to, t + MINUTE));
      }
      yield;
    }
    this.sampleReady = true;
  }

  /** Advance both simulations to `now` (live mode). */
  tick(now: number): void {
    this.liveMode = true;
    this.recentSource.generate(now, false);
    this.recentSource.drain(now + 1);
    if (this.sampleReady) {
      this.sampleSource.generate(now, false);
      this.sampleSource.drain(now + 1);
    }
  }

  private enrich(e: SimEvent, validate: boolean): EnrichedEvent | null {
    const input = { ...e.event, timestamp: e.ts };
    let parsed = input as ParsedClientEvent;
    if (validate) {
      // Live events go through the same schema ingest applies.
      const r = clientEventSchema.safeParse(input);
      if (!r.success) {
        this.rejected++;
        return null;
      }
      parsed = r.data;
    }
    const res = enrichEvent(parsed, { projectId: this.spec.id, now: e.ts, generateId: () => '' });
    return res.ok ? res.event : null;
  }

  private onRecentSession(events: SimEvent[]): void {
    const first = events[0]!;
    const r = this.recent;
    const sid = first.event.sessionId ?? `s_${r.sessionIds.size}`;
    if (r.sessionIds.find(sid) !== undefined) return; // already known (should not happen)
    r.sessionIds.id(sid);
    const enriched = this.enrich(first, false);
    const counted = first.ts >= this.rawFrom ? 1 : 0;
    r.sStart.push(first.ts);
    r.sEnd.push(first.ts);
    r.sDistinct.push(r.distincts.id(distinctOf(first)));
    r.sEvents.push(0);
    r.sPageviews.push(0);
    r.sEntry.push(r.dims.path.id(enriched?.path ?? null));
    r.sExit.push(r.dims.path.id(enriched?.path ?? null));
    r.sCountry.push(r.dims.country.id(enriched?.country ?? null));
    r.sDevice.push(r.dims.device.id(enriched?.device ?? 'unknown'));
    r.sBrowser.push(r.dims.browser.id(enriched?.browser ?? 'Unknown'));
    r.sReferrer.push(r.dims.referrer.id(enriched?.referrer ?? null));
    r.sCounted.push(counted);
    // A new session is a bounce until its second pageview.
    if (counted) this.agg.addSession(first.ts, 1, 1, 0);
  }

  private onRecentEvent(e: SimEvent): void {
    if (e.ts < this.rawFrom) return; // pre-roll: those minutes belong to the synthesised history
    const ev = this.enrich(e, this.liveMode);
    if (!ev) return;
    const r = this.recent;
    const s = (ev.sessionId ? r.sessionIds.find(ev.sessionId) : undefined) ?? NO_SESSION;
    const i = r.ts.push(ev.ts);
    const nameId = r.names.id(ev.name);
    r.name.push(nameId);
    r.distinct.push(r.distincts.id(ev.distinctId));
    r.session.push(s);
    r.path.push(r.dims.path.id(ev.path));
    r.referrer.push(r.dims.referrer.id(ev.referrer));
    r.country.push(r.dims.country.id(ev.country));
    r.device.push(r.dims.device.id(ev.device));
    r.browser.push(r.dims.browser.id(ev.browser));
    r.os.push(r.dims.os.id(ev.os));
    r.props.push(Object.keys(ev.properties).length ? ev.properties : null);

    const e2 = nameIndex(ev.name);
    this.agg.addEvent(ev.ts, e2);

    if (s !== NO_SESSION) {
      const counted = r.sCounted.get(s) === 1;
      const start = r.sStart.get(s);
      const prevEnd = r.sEnd.get(s);
      r.sEvents.set(s, r.sEvents.get(s) + 1);
      if (ev.ts > prevEnd) {
        r.sEnd.set(s, ev.ts);
        if (counted) this.agg.addSession(start, 0, 0, (ev.ts - prevEnd) / 1000);
      }
      if (ev.name === PAGEVIEW_EVENT) {
        const pv = r.sPageviews.get(s) + 1;
        r.sPageviews.set(s, pv);
        r.sExit.set(s, r.dims.path.id(ev.path));
        if (pv === 2 && counted) this.agg.addSession(start, 0, -1, 0);
      }
    }

    // Live counters (per second, per minute) and the tail buffer.
    const live = this.live;
    const sec = Math.floor(ev.ts / 1000);
    const slot = sec & 255;
    if (live.secKey[slot] !== sec) {
      live.secKey[slot] = sec;
      live.secCount[slot] = 0;
    }
    live.secCount[slot]! += 1;
    const minute = Math.floor(ev.ts / MINUTE);
    let names = live.minuteNames.get(minute);
    if (!names) {
      live.minuteNames.set(minute, (names = new Map()));
      for (const k of live.minuteNames.keys()) if (k < minute - 2) live.minuteNames.delete(k);
    }
    names.set(nameId, (names.get(nameId) ?? 0) + 1);
    if (this.liveMode) {
      live.tail.push(i);
      if (live.tail.length > 200) live.tail.splice(0, live.tail.length - 200);
    }
  }

  private onSampleSession(events: SimEvent[]): void {
    const first = events[0]!;
    this.sample.sStart.push(first.ts);
    this.sample.sUser.push(this.sample.users.id(distinctOf(first)));
  }

  private onSampleEvent(e: SimEvent): void {
    const s = this.sample;
    s.ts.push(e.ts);
    const n = nameIndex(nameOf(e));
    s.name.push(n < 0 ? 255 : n);
    s.user.push(s.users.id(distinctOf(e)));
  }

  /** Measure the per-session event mix, bounce rate, duration and dimension shares on the raw window. */
  private calibrate(): void {
    const a = this.agg;
    const from = this.rawFrom;
    const to = this.t0;
    const sessions = Math.max(1, a.sum('sessions', from, to));
    const perSession = new Float64Array(E);
    let total = 0;
    for (let e = 0; e < E; e++) {
      perSession[e] = a.sum('counts', from, to, [e]) / sessions;
      total += perSession[e]!;
    }
    const r = this.recent;
    const share = {} as Record<Dim, Float64Array>;
    const byName = new Float64Array(E);
    for (const d of DIMS) share[d] = new Float64Array(r.dims[d].size * E);
    for (let i = 0; i < r.size; i++) {
      const e = nameIndex(r.names.value(r.name.get(i))!);
      if (e < 0) continue;
      byName[e]!++;
      for (const d of DIMS) share[d][r.dimColumn(d).get(i) * E + e]!++;
    }
    for (const d of DIMS) {
      const arr = share[d];
      for (let k = 0; k < arr.length; k++) {
        const n = byName[k % E]!;
        arr[k] = n > 0 ? arr[k]! / n : 0;
      }
    }
    this.calibration = {
      perSession,
      eventsPerSession: total || 4,
      bounce: a.sum('bounces', from, to) / sessions,
      durSeconds: a.sum('dur', from, to) / sessions,
      share,
    };
  }

  /**
   * Fill every bucket before the raw window from the traffic model: the same
   * diurnal curve and rate the simulator follows, the calibrated per-session
   * mix, Poisson noise at session level (so the variance looks like real
   * traffic) and any incident windows.
   */
  private synthesiseHistory(): void {
    const a = this.agg;
    const c = this.calibration;
    const rng = new Rng(this.spec.seed ^ 0x27d4eb2f);
    const errorsAdj = (e: number) => (NAMES[e] === 'checkout_error' ? 20 : NAMES[e] === 'purchase' ? 0.55 : 1);
    const incidentAt = (t: number) => this.incidents().find((i) => i.projectId === this.spec.id && t >= i.start && t < i.until) ?? null;
    const fill = (t: number, seconds: number, diurnal: number, add: (e: number, n: number) => void, addS: (s: number, b: number, d: number) => void) => {
      const inc = incidentAt(t);
      const lambdaEvents = this.spec.rate * seconds * diurnal * incidentFactor(inc) * (seconds <= 60 ? 0.9 + 0.2 * rng.next() : 1);
      const sessions = poisson(rng, lambdaEvents / c.eventsPerSession);
      if (sessions === 0) return;
      for (let e = 0; e < E; e++) {
        let mean = c.perSession[e]!;
        if (inc?.type === 'errors') mean *= errorsAdj(e);
        if (inc?.type === 'outage') mean *= 0.6;
        const n = poisson(rng, sessions * mean);
        if (n > 0) add(e, n);
      }
      const b = c.bounce;
      const bounces = Math.min(sessions, Math.max(0, Math.round(sessions * b + rng.normal() * Math.sqrt(sessions * b * (1 - b)))));
      addS(sessions, bounces, sessions * c.durSeconds * (0.85 + 0.3 * rng.next()));
    };

    // Hourly history before per-minute coverage.
    for (let h = a.hStart; h < a.mStart / 60; h++) {
      const t = h * HOUR;
      const diurnal = (diurnalFactor(t + 7.5 * MINUTE) + diurnalFactor(t + 22.5 * MINUTE) + diurnalFactor(t + 37.5 * MINUTE) + diurnalFactor(t + 52.5 * MINUTE)) / 4;
      const hi = h - a.hStart;
      fill(
        t,
        3600,
        diurnal,
        (e, n) => (a.hCounts[hi * E + e]! += n),
        (s, b, d) => {
          a.hSessions[hi]! += s;
          a.hBounces[hi]! += b;
          a.hDur[hi]! += d;
        },
      );
    }
    // Per-minute history up to the raw window.
    const rawMinute = this.rawFrom / MINUTE;
    for (let m = a.mStart; m < rawMinute; m++) {
      const t = m * MINUTE;
      fill(
        t,
        60,
        diurnalFactor(t + 30_000),
        (e, n) => a.addEvent(t, e, n),
        (s, b, d) => a.addSession(t, s, b, d),
      );
    }
  }
}

