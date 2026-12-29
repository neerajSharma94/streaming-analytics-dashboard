import type { Logger } from 'pino';
import type { Redis } from '@driftline/node-kit';
import { compareStreamIds, decodeStreamEntry, KEYS, type EnrichedEvent } from '@driftline/shared';
import type { ProcessorConfig } from './config.js';
import type { LivePublisher } from './live.js';
import type { ProcessorMetrics } from './metrics.js';
import { isDataError, type EventWriter } from './writer.js';

export type StreamEntry = [id: string, fields: string[]];

interface DeadLetter {
  id: string;
  fields: string[];
  error: string;
  deliveries: number;
}

export interface ConsumerOptions {
  /** Connection used for the blocking XREADGROUP; must not be shared. */
  blocking: Redis;
  /** Connection for everything else. */
  redis: Redis;
  writer: Pick<EventWriter, 'write'>;
  live?: Pick<LivePublisher, 'publish'>;
  metrics?: ProcessorMetrics;
  log?: Logger;
  config: Pick<
    ProcessorConfig,
    'consumerName' | 'batchSize' | 'blockMs' | 'claimIdleMs' | 'claimIntervalMs' | 'maxDeliveries' | 'dlqMaxLen' | 'trimIntervalMs'
  >;
  stream?: string;
  group?: string;
  dlq?: string;
}

export interface HandleResult {
  inserted: number;
  duplicates: number;
  deadLettered: number;
  acked: number;
}

/**
 * One member of the `processors` consumer group.
 *
 * Delivery semantics: at-least-once. An entry is XACKed only after its row
 * is committed (or it has been copied to the dead-letter stream). If the
 * process dies mid-batch the entries stay in the group's pending list and
 * another member reclaims them with XAUTOCLAIM once they've been idle for
 * `claimIdleMs`. The database write is idempotent, so redelivery is harmless.
 */
export class StreamConsumer {
  readonly stream: string;
  readonly group: string;
  readonly dlq: string;
  private running = false;
  private lastClaim = 0;
  private lastTrim = 0;
  private claimCursor = '0-0';
  private loopDone: Promise<void> | undefined;

  constructor(private o: ConsumerOptions) {
    this.stream = o.stream ?? KEYS.ingestStream;
    this.group = o.group ?? KEYS.consumerGroup;
    this.dlq = o.dlq ?? KEYS.deadLetterStream;
  }

  get name(): string {
    return this.o.config.consumerName;
  }

  /** Create the group (and stream) if needed. Starting at 0 processes anything appended before the first consumer. */
  async ensureGroup(): Promise<void> {
    try {
      await this.o.redis.xgroup('CREATE', this.stream, this.group, '0', 'MKSTREAM');
    } catch (err) {
      if (!String((err as Error).message).includes('BUSYGROUP')) throw err;
    }
  }

  /** Read never-delivered entries. */
  async readNew(blockMs = this.o.config.blockMs): Promise<StreamEntry[]> {
    const res = (await this.o.blocking.xreadgroup(
      'GROUP',
      this.group,
      this.name,
      'COUNT',
      this.o.config.batchSize,
      'BLOCK',
      blockMs,
      'STREAMS',
      this.stream,
      '>',
    )) as [string, StreamEntry[]][] | null;
    return res?.[0]?.[1] ?? [];
  }

  /**
   * Take over entries that have sat unacknowledged for too long, whoever owns
   * them (a crashed peer, or ourselves after a failed write). Entries that
   * have been delivered too many times are dead-lettered instead of retried
   * forever.
   */
  async reclaim(): Promise<HandleResult> {
    const total: HandleResult = { inserted: 0, duplicates: 0, deadLettered: 0, acked: 0 };
    const res = (await this.o.redis.xautoclaim(
      this.stream,
      this.group,
      this.name,
      this.o.config.claimIdleMs,
      this.claimCursor,
      'COUNT',
      this.o.config.batchSize,
    )) as [string, (StreamEntry | null)[], string[]?];
    const [next, rawEntries, deletedIds = []] = res;
    this.claimCursor = next;
    const entries = rawEntries.filter((e): e is StreamEntry => e !== null && Array.isArray(e[1]));
    if (deletedIds.length) this.o.log?.warn({ count: deletedIds.length }, 'pending entries were trimmed before processing');
    if (entries.length === 0) return total;
    this.o.metrics?.reclaimed.inc(entries.length);
    this.o.log?.info({ count: entries.length }, 'reclaimed idle pending entries');

    const deliveries = await this.deliveryCounts(entries);
    const fresh: StreamEntry[] = [];
    const exhausted: DeadLetter[] = [];
    for (const e of entries) {
      const n = deliveries.get(e[0]) ?? 1;
      if (n > this.o.config.maxDeliveries) {
        exhausted.push({ id: e[0], fields: e[1], error: `exceeded ${this.o.config.maxDeliveries} deliveries`, deliveries: n });
      } else fresh.push(e);
    }
    if (exhausted.length) {
      await this.deadLetter(exhausted);
      await this.o.redis.xack(this.stream, this.group, ...exhausted.map((d) => d.id));
      total.deadLettered += exhausted.length;
      total.acked += exhausted.length;
    }
    if (fresh.length) {
      const r = await this.handle(fresh, deliveries);
      total.inserted += r.inserted;
      total.duplicates += r.duplicates;
      total.deadLettered += r.deadLettered;
      total.acked += r.acked;
    }
    return total;
  }

  private async deliveryCounts(entries: StreamEntry[]): Promise<Map<string, number>> {
    const ids = entries.map((e) => e[0]).sort(compareStreamIds);
    const rows = (await this.o.redis.xpending(
      this.stream,
      this.group,
      ids[0]!,
      ids.at(-1)!,
      ids.length * 2,
      this.name,
    )) as [string, string, number, number][];
    return new Map(rows.map(([id, , , n]) => [id, Number(n)]));
  }

  /** Decode, write, dead-letter poison, then XACK. Throws (without acking) on infrastructure errors. */
  async handle(entries: StreamEntry[], deliveries?: Map<string, number>): Promise<HandleResult> {
    const valid: { id: string; event: EnrichedEvent }[] = [];
    const poison: DeadLetter[] = [];
    for (const [id, fields] of entries) {
      const d = decodeStreamEntry(fields);
      if (d.ok) valid.push({ id, event: d.event });
      else poison.push({ id, fields, error: d.error, deliveries: deliveries?.get(id) ?? 1 });
    }

    const end = this.o.metrics?.batchDuration.startTimer();
    let inserted: EnrichedEvent[];
    try {
      inserted = await this.o.writer.write(valid.map((v) => v.event));
    } catch (err) {
      if (!isDataError(err)) {
        this.o.metrics?.batches.inc({ result: 'retry' });
        throw err;
      }
      // One bad row fails the whole statement. Retry row by row to isolate it,
      // so good events in the same batch still land and only the culprit is dead-lettered.
      this.o.log?.warn({ err: (err as Error).message }, 'batch hit a data error, isolating offending rows');
      inserted = [];
      for (const v of valid) {
        try {
          inserted.push(...(await this.o.writer.write([v.event])));
        } catch (rowErr) {
          if (!isDataError(rowErr)) throw rowErr;
          poison.push({
            id: v.id,
            fields: ['e', JSON.stringify(v.event)],
            error: `db: ${(rowErr as Error).message}`,
            deliveries: deliveries?.get(v.id) ?? 1,
          });
        }
      }
    } finally {
      end?.();
    }

    if (poison.length) await this.deadLetter(poison);
    const ids = entries.map((e) => e[0]);
    if (ids.length) await this.o.redis.xack(this.stream, this.group, ...ids);

    const duplicates = valid.length - inserted.length - poison.filter((p) => valid.some((v) => v.id === p.id)).length;
    const m = this.o.metrics;
    if (m) {
      m.batches.inc({ result: 'ok' });
      m.events.inc({ result: 'inserted' }, inserted.length);
      if (duplicates > 0) m.events.inc({ result: 'duplicate' }, duplicates);
      if (poison.length) m.events.inc({ result: 'dead_lettered' }, poison.length);
      const now = Date.now();
      for (const e of inserted) m.endToEnd.observe((now - e.receivedAt) / 1000);
    }
    // Live counters are best effort: the data is already durable.
    if (this.o.live) await this.o.live.publish(inserted).catch((err) => this.o.log?.warn({ err }, 'live publish failed'));
    return { inserted: inserted.length, duplicates, deadLettered: poison.length, acked: ids.length };
  }

  private async deadLetter(items: DeadLetter[]): Promise<void> {
    const p = this.o.redis.pipeline();
    for (const d of items) {
      const payload = d.fields[d.fields.indexOf('e') + 1] ?? JSON.stringify(d.fields);
      p.xadd(
        this.dlq,
        'MAXLEN',
        '~',
        this.o.config.dlqMaxLen,
        '*',
        'e',
        payload,
        'error',
        d.error,
        'sourceId',
        d.id,
        'deliveries',
        String(d.deliveries),
        'consumer',
        this.name,
        'failedAt',
        String(Date.now()),
      );
    }
    const res = await p.exec();
    const failed = res?.find(([err]) => err);
    if (failed) throw failed[0];
    this.o.log?.warn({ count: items.length, sample: items[0]?.error }, 'moved entries to dead-letter stream');
  }

  /**
   * Trim entries every group has both received and acknowledged. The safe
   * floor is the oldest still-pending id (or the last delivered id when
   * nothing is pending); XTRIM MINID ~ lets Redis drop whole macro-nodes.
   */
  async trim(): Promise<number> {
    const groups = (await this.o.redis.xinfo('GROUPS', this.stream)) as (string | number)[][];
    let floor: string | null = null;
    for (const g of groups) {
      const f = (k: string) => g[g.indexOf(k) + 1];
      const lastDelivered = String(f('last-delivered-id'));
      let groupFloor = lastDelivered;
      if (Number(f('pending')) > 0) {
        const summary = (await this.o.redis.xpending(this.stream, String(f('name')))) as [number, string, string, unknown];
        if (summary[1] && compareStreamIds(summary[1], groupFloor) < 0) groupFloor = summary[1];
      }
      if (floor === null || compareStreamIds(groupFloor, floor) < 0) floor = groupFloor;
    }
    if (!floor || floor === '0-0') return 0;
    // `~` alone carries an implicit LIMIT (100 macro-nodes ≈ 10k entries per call),
    // which falls behind at a few thousand events/s. LIMIT 0 lifts it while still
    // only dropping whole nodes.
    return Number(await this.o.redis.xtrim(this.stream, 'MINID', '~', floor, 'LIMIT', 0));
  }

  /** One iteration of the main loop. Exposed for tests. */
  async tick(): Promise<HandleResult | null> {
    const now = Date.now();
    if (now - this.lastClaim >= this.o.config.claimIntervalMs) {
      this.lastClaim = now;
      await this.reclaim();
    }
    if (now - this.lastTrim >= this.o.config.trimIntervalMs) {
      this.lastTrim = now;
      await this.trim().catch((err) => this.o.log?.warn({ err }, 'trim failed'));
    }
    const entries = await this.readNew();
    if (entries.length === 0) return null;
    return this.handle(entries);
  }

  start(): void {
    this.running = true;
    this.loopDone = (async () => {
      let backoff = 250;
      while (this.running) {
        try {
          await this.tick();
          backoff = 250;
        } catch (err) {
          // Unacked entries stay pending and will be reclaimed; back off so a DB outage isn't a hot loop.
          this.o.log?.error({ err: (err as Error).message, backoffMs: backoff }, 'batch failed, will retry');
          await new Promise((r) => setTimeout(r, backoff));
          backoff = Math.min(backoff * 2, 10_000);
        }
      }
    })();
  }

  /** Finish the in-flight batch (at most one BLOCK timeout), then stop. */
  async stop(): Promise<void> {
    this.running = false;
    await this.loopDone;
  }
}
