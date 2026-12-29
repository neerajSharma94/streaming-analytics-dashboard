/** Small, allocation-light statistics used by the alert engine, the API and the web worker. */

export function sum(xs: readonly number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function mean(xs: readonly number[]): number {
  return xs.length === 0 ? Number.NaN : sum(xs) / xs.length;
}

/** Sample standard deviation (n - 1). Returns 0 for fewer than two points. */
export function stddev(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let acc = 0;
  for (const x of xs) acc += (x - m) ** 2;
  return Math.sqrt(acc / (xs.length - 1));
}

/**
 * z-score of `value` against a baseline window. A flat baseline (stddev 0) is a
 * real situation for low-traffic events; treat any deviation from it as
 * infinitely surprising rather than dividing by zero.
 */
export function zScore(value: number, baseline: readonly number[]): number {
  if (baseline.length === 0) return 0;
  const m = mean(baseline);
  const sd = stddev(baseline);
  if (sd === 0) return value === m ? 0 : value > m ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  return (value - m) / sd;
}

/** Linear-interpolated quantile (type 7, same as numpy default). `q` in [0, 1]. */
export function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return Number.NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

/** Rolling sums over a fixed window, e.g. 1-minute buckets → 5-minute windows. */
export function rollingSum(xs: readonly number[], window: number): number[] {
  if (window <= 0) throw new Error('window must be positive');
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < xs.length; i++) {
    acc += xs[i] as number;
    if (i >= window) acc -= xs[i - window] as number;
    if (i >= window - 1) out.push(acc);
  }
  return out;
}

/** Percentage change, guarded against a zero base. */
export function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}
