import type { SystemHealth, SystemHealthSample } from '@driftline/shared';
import { Rng } from '../../../../generator/src/random';
import type { ProjectWorld } from './world';

const HISTORY = 360; // 30 minutes at 5 s, like the API's monitor
const STEP = 5000;

/**
 * Simulated pipeline metrics for the demo's System health page. There is no
 * Redis stream or Prometheus here: ingest throughput is the real rate of
 * simulated events, everything else (lag, pending, DLQ, latencies) is a
 * plausible synthetic signal around it. The page labels it as simulated.
 */
export class SystemSim {
  private history: SystemHealthSample[] = [];
  private rng = new Rng(0x51e7);
  private dlq = 3;
  private p95 = 9;
  private lastLag = 0;
  private startedAt: number;
  private reclaimed = 14;

  constructor(private worlds: () => ProjectWorld[], now: number) {
    this.startedAt = now - 26 * 3_600_000;
    const end = Math.floor(now / STEP) * STEP;
    for (let k = HISTORY; k >= 1; k--) this.history.push(this.point(end - k * STEP));
  }

  private eventsBetween(from: number, to: number): number {
    let n = 0;
    for (const w of this.worlds()) n += w.recent.lowerBound(to) - w.recent.lowerBound(from);
    return n;
  }

  private point(at: number): SystemHealthSample {
    const rng = this.rng;
    const ingestRate = this.eventsBetween(at - STEP, at) / (STEP / 1000);
    // Processors trail ingest by a batch or two; lag is whatever is in flight.
    const lag = Math.max(0, Math.round(this.lastLag * 0.4 + ingestRate * (0.2 + rng.next() * 0.6)));
    const processRate = Math.max(0, ingestRate + (this.lastLag - lag) / (STEP / 1000));
    this.lastLag = lag;
    if (rng.chance(0.004)) this.dlq++;
    this.p95 = Math.min(28, Math.max(5, this.p95 + rng.normal() * 0.9 + (9 - this.p95) * 0.15));
    return { at, ingestRate, processRate, lag, pending: Math.round(rng.next() * 6), dlq: this.dlq, apiP95Ms: Math.round(this.p95 * 10) / 10 };
  }

  sample(now: number): void {
    const at = Math.floor(now / STEP) * STEP;
    if (this.history.length && this.history.at(-1)!.at >= at) return;
    this.history.push(this.point(at));
    if (this.history.length > HISTORY) this.history.shift();
  }

  snapshot(now: number, sseClients: number): SystemHealth {
    this.sample(now);
    const last = this.history.at(-1)!;
    const accepted = this.eventsBetween(this.startedAt, now + 1);
    const rejected = this.worlds().reduce((s, w) => s + w.rejected, 0) + Math.round(accepted * 0.0004);
    const pending1 = Math.round(last.pending / 2);
    return {
      services: [
        { name: 'ingest', url: 'simulated', up: true, instances: 1 },
        { name: 'processor', url: 'simulated', up: true, instances: 2 },
        { name: 'alerts', url: 'simulated', up: true, instances: 1 },
        { name: 'api', url: 'self', up: true },
      ],
      ingest: {
        acceptedTotal: accepted,
        rejectedTotal: rejected,
        rateLimitedTotal: 0,
        backpressureTotal: 0,
        ratePerSec: last.ingestRate,
        p95BatchMs: 2.4 + this.rng.next() * 1.5,
      },
      stream: {
        length: last.lag + last.pending + Math.round(last.ingestRate * 2),
        lag: last.lag,
        pending: last.pending,
        consumers: [
          { name: 'processor-1', pending: pending1, idleMs: Math.round(this.rng.next() * 1800) },
          { name: 'processor-2', pending: last.pending - pending1, idleMs: Math.round(this.rng.next() * 1800) },
        ],
        dlqLength: last.dlq,
      },
      processor: {
        processedTotal: Math.max(0, accepted - last.lag - last.pending),
        duplicatesTotal: Math.round(accepted * 0.0007),
        deadLetteredTotal: last.dlq,
        reclaimedTotal: this.reclaimed,
        ratePerSec: last.processRate,
        p95BatchMs: 9 + this.rng.next() * 6,
      },
      api: {
        p95QueryMs: last.apiP95Ms,
        p50QueryMs: last.apiP95Ms === null ? null : Math.round(last.apiP95Ms * 0.45 * 10) / 10,
        sseClients,
      },
      history: this.history.slice(),
    };
  }
}
