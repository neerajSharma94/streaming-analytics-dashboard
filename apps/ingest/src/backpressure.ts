import { KEYS } from '@driftline/shared';
import type { Redis } from '@driftline/node-kit';

export interface BackpressureOptions {
  highWatermark: number;
  lowWatermark: number;
  memoryHighRatio: number;
  pollMs?: number;
}

export type PressureReason = 'consumer_lag' | 'redis_memory' | null;

/**
 * Watches how far the processor group lags behind the stream and how full
 * Redis is. Above the high watermark the ingest endpoint answers 503 with
 * Retry-After until lag drains below the low watermark. The hysteresis band
 * stops it flapping on every poll, and clients (or the SDK) back off instead
 * of growing an unbounded queue in Redis.
 */
export class BackpressureMonitor {
  lag = 0;
  memoryRatio = 0;
  private shedding: PressureReason = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private redis: Redis,
    private opts: BackpressureOptions,
  ) {}

  get reason(): PressureReason {
    return this.shedding;
  }

  start(): void {
    const tick = () =>
      this.poll()
        .catch(() => undefined)
        .finally(() => {
          this.timer = setTimeout(tick, this.opts.pollMs ?? 500);
          this.timer.unref();
        });
    void tick();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  async poll(): Promise<void> {
    this.lag = await readGroupLag(this.redis);
    const info = await this.redis.info('memory');
    const used = Number(/used_memory:(\d+)/.exec(info)?.[1] ?? 0);
    const max = Number(/maxmemory:(\d+)/.exec(info)?.[1] ?? 0);
    this.memoryRatio = max > 0 ? used / max : 0;
    this.update();
  }

  /** Exposed for tests: apply the hysteresis rule to the current readings. */
  update(): void {
    if (this.memoryRatio >= this.opts.memoryHighRatio) {
      this.shedding = 'redis_memory';
    } else if (this.shedding === 'redis_memory' && this.memoryRatio < this.opts.memoryHighRatio - 0.1) {
      this.shedding = this.lag >= this.opts.highWatermark ? 'consumer_lag' : null;
    } else if (this.lag >= this.opts.highWatermark) {
      this.shedding = 'consumer_lag';
    } else if (this.shedding === 'consumer_lag' && this.lag < this.opts.lowWatermark) {
      this.shedding = null;
    }
  }
}

/**
 * Entries in the stream not yet delivered to the processor group. Redis 7+
 * reports it directly in XINFO GROUPS; if the group doesn't exist yet (no
 * processor has started) everything in the stream is lag.
 */
export async function readGroupLag(redis: Redis): Promise<number> {
  let groups: unknown[] = [];
  try {
    groups = (await redis.xinfo('GROUPS', KEYS.ingestStream)) as unknown[];
  } catch {
    return 0; // stream doesn't exist yet
  }
  for (const g of groups) {
    const arr = g as (string | number | null)[];
    const field = (name: string) => arr[arr.indexOf(name) + 1];
    if (field('name') !== KEYS.consumerGroup) continue;
    const lag = field('lag');
    if (lag !== null && lag !== undefined) return Number(lag);
  }
  return Number(await redis.xlen(KEYS.ingestStream));
}
