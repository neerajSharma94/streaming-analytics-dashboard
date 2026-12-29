import { z } from 'zod';

export const INTERVALS = ['1m', '5m', '15m', '1h', '1d'] as const;
export type Interval = (typeof INTERVALS)[number];

export const INTERVAL_MS: Record<Interval, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '1d': 86_400_000,
};

/** Relative presets the UI offers. "live" ranges keep sliding forward. */
export const RANGE_PRESETS = {
  '15m': 15 * 60_000,
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
  '90d': 90 * 86_400_000,
} as const;
export type RangePreset = keyof typeof RANGE_PRESETS;

/** Pick the finest interval that keeps a chart under ~maxPoints buckets. */
export function pickInterval(rangeMs: number, maxPoints = 400): Interval {
  for (const i of INTERVALS) if (rangeMs / INTERVAL_MS[i] <= maxPoints) return i;
  return '1d';
}

/** Floor a timestamp to its bucket start (UTC). */
export function bucketStart(ts: number, interval: Interval): number {
  const ms = INTERVAL_MS[interval];
  return Math.floor(ts / ms) * ms;
}

/** All bucket starts in [from, to), so gaps render as zero instead of disappearing. */
export function bucketRange(from: number, to: number, interval: Interval): number[] {
  const ms = INTERVAL_MS[interval];
  const out: number[] = [];
  for (let t = bucketStart(from, interval); t < to; t += ms) out.push(t);
  return out;
}

/** Densify sparse rows into a full bucket axis. */
export function fillBuckets(
  rows: readonly { t: number; v: number }[],
  from: number,
  to: number,
  interval: Interval,
): { t: number[]; v: number[] } {
  const axis = bucketRange(from, to, interval);
  const map = new Map<number, number>();
  for (const r of rows) map.set(r.t, (map.get(r.t) ?? 0) + r.v);
  return { t: axis, v: axis.map((t) => map.get(t) ?? 0) };
}

export const timeRangeQuery = z
  .object({
    from: z.coerce.number().int().positive(),
    to: z.coerce.number().int().positive(),
  })
  .refine((r) => r.to > r.from, { message: '`to` must be after `from`' })
  .refine((r) => r.to - r.from <= 400 * 86_400_000, { message: 'range too large (max 400 days)' });
