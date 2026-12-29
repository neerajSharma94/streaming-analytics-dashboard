import type { Registry } from 'prom-client';
import type { Redis } from '@driftline/node-kit';
import { readStreamStats } from '@driftline/node-kit';
import {
  bucketsOf,
  diffBuckets,
  parsePrometheus,
  quantileFromBuckets,
  sumMetric,
  type PromSample,
  type ServiceHealth,
  type SystemHealth,
  type SystemHealthSample,
} from '@driftline/shared';

interface Scrape {
  at: number;
  samples: Record<string, PromSample[] | null>;
  errors: Record<string, string>;
}

const HISTORY = 360; // 30 minutes at 5 s

/**
 * Builds the system-health view from the services' own Prometheus endpoints
 * (the same numbers a Prometheus server would scrape) plus live stream stats
 * from Redis. Rates and the recent p95 come from deltas between consecutive
 * scrapes, so they reflect the last interval, not lifetime averages.
 */
export class SystemMonitor {
  private prev: Scrape | null = null;
  private last: Scrape | null = null;
  private history: SystemHealthSample[] = [];
  /** Scrapes from the last minute: latency quantiles are computed over this window. */
  private window: Scrape[] = [];
  private timer: NodeJS.Timeout | undefined;
  private latest: Omit<SystemHealth, 'history' | 'stream'> | null = null;

  constructor(
    private redis: Redis,
    private targets: Record<string, string>,
    private ownRegistry: Registry,
    private intervalMs = 5000,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  start(): void {
    void this.sample();
    this.timer = setInterval(() => void this.sample(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async scrape(): Promise<Scrape> {
    const samples: Scrape['samples'] = {};
    const errors: Scrape['errors'] = {};
    // A target may list several comma-separated URLs (one per replica): their
    // samples are concatenated, and counters/histograms sum naturally.
    await Promise.all(
      Object.entries(this.targets).map(async ([name, list]) => {
        const urls = list.split(',').map((u) => u.trim()).filter(Boolean);
        const results = await Promise.allSettled(
          urls.map(async (url) => {
            const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(2000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return parsePrometheus(await res.text());
          }),
        );
        const ok = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
        const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${urls[i]}: ${(r.reason as Error).message}`] : []));
        samples[name] = ok.length ? ok.flat() : null;
        if (failed.length) errors[name] = failed.join('; ');
      }),
    );
    samples.api = parsePrometheus(await this.ownRegistry.metrics());
    return { at: Date.now(), samples, errors };
  }

  async sample(): Promise<void> {
    const scrape = await this.scrape().catch(() => null);
    if (!scrape) return;
    this.prev = this.last;
    this.last = scrape;
    this.window.push(scrape);
    while (this.window.length > 2 && this.window[1]!.at <= scrape.at - 60_000) this.window.shift();
    const oldest = this.window.length > 1 ? this.window[0]!.samples : undefined;
    const stream = await readStreamStats(this.redis).catch(() => null);

    const s = scrape.samples;
    const p = this.prev?.samples;
    const dt = this.prev ? (scrape.at - this.prev.at) / 1000 : 0;
    const rate = (svc: string, metric: string, filter?: Record<string, string>) => {
      const now = s[svc];
      const before = p?.[svc];
      if (!now || !before || dt <= 0) return 0;
      return Math.max(0, (sumMetric(now, metric, filter) - sumMetric(before, metric, filter)) / dt);
    };
    const recentQuantile = (svc: string, metric: string, q: number) => {
      const now = s[svc];
      if (!now) return null;
      const before = oldest?.[svc];
      const cur = bucketsOf(now, metric);
      const delta = before ? diffBuckets(cur, bucketsOf(before, metric)) : cur;
      const v = quantileFromBuckets(delta, q);
      return v === null ? null : v * 1000;
    };

    const ingest = s.ingest ?? [];
    const proc = s.processor ?? [];
    const api = s.api ?? [];
    const services: ServiceHealth[] = [
      ...Object.entries(this.targets).map(([name, url]) => ({
        name,
        url,
        up: s[name] !== null && !scrape.errors[name],
        instances: url.split(',').filter(Boolean).length,
        ...(scrape.errors[name] ? { error: scrape.errors[name] } : {}),
      })),
      { name: 'api', url: 'self', up: true },
    ];

    this.latest = {
      services,
      ingest: {
        acceptedTotal: sumMetric(ingest, 'dl_ingest_events_total', { result: 'accepted' }),
        rejectedTotal: sumMetric(ingest, 'dl_ingest_events_total', { result: 'rejected' }),
        rateLimitedTotal: sumMetric(ingest, 'dl_ingest_rate_limited_total'),
        backpressureTotal: sumMetric(ingest, 'dl_ingest_backpressure_total'),
        ratePerSec: rate('ingest', 'dl_ingest_events_total', { result: 'accepted' }),
        p95BatchMs: recentQuantile('ingest', 'dl_ingest_batch_duration_seconds', 0.95),
      },
      processor: {
        processedTotal: sumMetric(proc, 'dl_processor_events_total', { result: 'inserted' }),
        duplicatesTotal: sumMetric(proc, 'dl_processor_events_total', { result: 'duplicate' }),
        deadLetteredTotal: sumMetric(proc, 'dl_processor_events_total', { result: 'dead_lettered' }),
        reclaimedTotal: sumMetric(proc, 'dl_processor_reclaimed_total'),
        ratePerSec: rate('processor', 'dl_processor_events_total', { result: 'inserted' }),
        p95BatchMs: recentQuantile('processor', 'dl_processor_batch_duration_seconds', 0.95),
      },
      api: {
        p95QueryMs: recentQuantile('api', 'dl_api_query_duration_seconds', 0.95),
        p50QueryMs: recentQuantile('api', 'dl_api_query_duration_seconds', 0.5),
        sseClients: sumMetric(api, 'dl_api_sse_clients'),
      },
    };

    if (this.prev) {
      this.history.push({
        at: scrape.at,
        ingestRate: this.latest.ingest.ratePerSec,
        processRate: this.latest.processor.ratePerSec,
        lag: stream?.lag ?? 0,
        pending: stream?.pending ?? 0,
        dlq: stream?.dlqLength ?? 0,
        apiP95Ms: this.latest.api.p95QueryMs,
      });
      if (this.history.length > HISTORY) this.history.shift();
    }
  }

  async snapshot(): Promise<SystemHealth> {
    if (!this.latest) await this.sample();
    const stream = await readStreamStats(this.redis);
    return {
      ...this.latest!,
      stream: {
        length: stream.length,
        lag: stream.lag,
        pending: stream.pending,
        consumers: stream.consumers,
        dlqLength: stream.dlqLength,
      },
      history: this.history,
    };
  }
}
