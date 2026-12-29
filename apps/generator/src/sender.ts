import { randomUUID } from 'node:crypto';
import type { ClientEvent } from '@driftline/shared';

export interface SenderStats {
  sent: number;
  accepted: number;
  rejected: number;
  retries: number;
  throttled: number;
  failedBatches: number;
  inFlight: number;
}

interface Pending {
  key: string;
  events: ClientEvent[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Batches events per project and POSTs them to the ingest endpoint with
 * bounded concurrency. Every event gets a messageId before its first attempt,
 * so a retried batch (timeout, 429, 503) is deduplicated downstream instead of
 * double counted. Honors Retry-After.
 */
export class Sender {
  readonly stats: SenderStats = { sent: 0, accepted: 0, rejected: 0, retries: 0, throttled: 0, failedBatches: 0, inFlight: 0 };
  private buffers = new Map<string, ClientEvent[]>();
  private queue: Pending[] = [];
  private waiters: (() => void)[] = [];
  private timer: NodeJS.Timeout;

  constructor(
    private url: string,
    private opts: { batchSize: number; concurrency: number; flushMs?: number; maxRetries?: number },
  ) {
    this.timer = setInterval(() => this.flushAll(), opts.flushMs ?? 250);
    this.timer.unref();
  }

  add(key: string, event: ClientEvent): void {
    let buf = this.buffers.get(key);
    if (!buf) this.buffers.set(key, (buf = []));
    buf.push({ messageId: randomUUID(), ...event });
    if (buf.length >= this.opts.batchSize) this.flush(key);
  }

  /** Resolves when the queue has room, for producers that can outpace the network (backfill). */
  async ready(): Promise<void> {
    while (this.queue.length + this.stats.inFlight >= this.opts.concurrency * 4) {
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }

  private flush(key: string): void {
    const buf = this.buffers.get(key);
    if (!buf || buf.length === 0) return;
    this.buffers.set(key, []);
    this.queue.push({ key, events: buf });
    this.pump();
  }

  flushAll(): void {
    for (const key of this.buffers.keys()) this.flush(key);
  }

  private pump(): void {
    while (this.stats.inFlight < this.opts.concurrency && this.queue.length > 0) {
      const p = this.queue.shift()!;
      this.stats.inFlight++;
      void this.send(p).finally(() => {
        this.stats.inFlight--;
        this.waiters.splice(0).forEach((w) => w());
        this.pump();
      });
    }
  }

  private async send(p: Pending): Promise<void> {
    const body = JSON.stringify({ batch: p.events, sentAt: Date.now() });
    const maxRetries = this.opts.maxRetries ?? 20;
    let failures = 0;
    // Throttling (429/503) is the server asking us to slow down, not a failure:
    // wait as told and retry indefinitely. Only real errors count toward maxRetries.
    for (;;) {
      try {
        const res = await fetch(this.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': p.key },
          body,
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 202 || res.status === 400) {
          const r = (await res.json()) as { accepted?: number; rejected?: unknown[] };
          this.stats.sent += p.events.length;
          this.stats.accepted += r.accepted ?? 0;
          this.stats.rejected += r.rejected?.length ?? 0;
          return;
        }
        if (res.status === 429 || res.status === 503) {
          this.stats.throttled++;
          const retryAfter = Number(res.headers.get('retry-after') ?? '1');
          await res.body?.cancel();
          await sleep(Math.max(250, retryAfter * 1000));
          continue;
        }
        await res.body?.cancel();
        throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        if (failures >= maxRetries) {
          this.stats.failedBatches++;
          console.error(`[generator] batch dropped after ${failures + 1} failed attempts: ${(err as Error).message}`);
          return;
        }
        this.stats.retries++;
        await sleep(Math.min(10_000, 250 * 2 ** failures));
        failures++;
      }
    }
  }

  async drain(): Promise<void> {
    this.flushAll();
    while (this.queue.length > 0 || this.stats.inFlight > 0) await sleep(50);
  }

  close(): void {
    clearInterval(this.timer);
  }
}
