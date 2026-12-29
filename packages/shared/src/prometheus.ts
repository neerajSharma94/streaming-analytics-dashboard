/** Minimal parser for the Prometheus text exposition format (enough for our own exporters). */

export interface PromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

const LINE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(\{(.*)\})?\s+(\S+)(?:\s+\d+)?$/;
const LABEL = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;

export function parsePrometheus(text: string): PromSample[] {
  const out: PromSample[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = LINE.exec(line);
    if (!m) continue;
    const labels: Record<string, string> = {};
    if (m[3]) {
      for (const lm of m[3].matchAll(LABEL)) {
        labels[lm[1] as string] = (lm[2] as string).replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
      }
    }
    const v = m[4] as string;
    const value = v === '+Inf' ? Infinity : v === '-Inf' ? -Infinity : Number(v);
    out.push({ name: m[1] as string, labels, value });
  }
  return out;
}

function matches(labels: Record<string, string>, filter?: Record<string, string>): boolean {
  if (!filter) return true;
  return Object.entries(filter).every(([k, v]) => labels[k] === v);
}

/** Sum every sample of a metric (optionally filtered by labels). */
export function sumMetric(samples: readonly PromSample[], name: string, filter?: Record<string, string>): number {
  let s = 0;
  for (const x of samples) if (x.name === name && matches(x.labels, filter)) s += x.value;
  return s;
}

/**
 * Estimate a quantile from cumulative histogram buckets, the same way
 * PromQL's histogram_quantile() does (linear interpolation within a bucket).
 * Buckets with the same `le` across label sets are summed first.
 */
export function histogramQuantile(
  samples: readonly PromSample[],
  name: string,
  q: number,
  filter?: Record<string, string>,
): number | null {
  const byLe = new Map<number, number>();
  for (const s of samples) {
    if (s.name !== `${name}_bucket` || !matches(s.labels, filter)) continue;
    const le = s.labels.le === '+Inf' ? Infinity : Number(s.labels.le);
    byLe.set(le, (byLe.get(le) ?? 0) + s.value);
  }
  return quantileFromBuckets([...byLe.entries()].map(([le, count]) => ({ le, count })), q);
}

export function quantileFromBuckets(buckets: { le: number; count: number }[], q: number): number | null {
  const sorted = [...buckets].sort((a, b) => a.le - b.le);
  const total = sorted.at(-1)?.count ?? 0;
  if (total === 0) return null;
  const rank = q * total;
  let prevLe = 0;
  let prevCount = 0;
  for (const b of sorted) {
    if (b.count >= rank) {
      if (b.le === Infinity) return prevLe; // can't interpolate into +Inf
      const inBucket = b.count - prevCount;
      if (inBucket === 0) return b.le;
      return prevLe + (b.le - prevLe) * ((rank - prevCount) / inBucket);
    }
    prevLe = b.le;
    prevCount = b.count;
  }
  return prevLe;
}

/** Subtract two cumulative bucket snapshots to get the distribution within an interval. */
export function diffBuckets(
  now: { le: number; count: number }[],
  before: { le: number; count: number }[],
): { le: number; count: number }[] {
  const prev = new Map(before.map((b) => [b.le, b.count]));
  return now.map((b) => ({ le: b.le, count: Math.max(0, b.count - (prev.get(b.le) ?? 0)) }));
}

export function bucketsOf(
  samples: readonly PromSample[],
  name: string,
  filter?: Record<string, string>,
): { le: number; count: number }[] {
  const byLe = new Map<number, number>();
  for (const s of samples) {
    if (s.name !== `${name}_bucket` || !matches(s.labels, filter)) continue;
    const le = s.labels.le === '+Inf' ? Infinity : Number(s.labels.le);
    byLe.set(le, (byLe.get(le) ?? 0) + s.value);
  }
  return [...byLe.entries()].map(([le, count]) => ({ le, count })).sort((a, b) => a.le - b.le);
}
