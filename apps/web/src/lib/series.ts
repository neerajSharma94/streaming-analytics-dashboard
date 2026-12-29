import { INTERVAL_MS, type TimeseriesResponse } from '@driftline/shared';

/**
 * Trim buckets that don't cover a full interval: the first one when the range
 * starts mid-bucket, and the newest one(s) that are still filling up. Plotted,
 * a half-full bucket looks like a sudden drop in traffic; summed totals (KPIs,
 * stat tiles) keep using the untrimmed response.
 */
export function completeBuckets(resp: TimeseriesResponse, now = Date.now()): TimeseriesResponse {
  const step = INTERVAL_MS[resp.interval];
  const ts = resp.timestamps;
  let start = 0;
  let end = ts.length;
  while (start < end && ts[start]! < resp.from) start++;
  while (end > start && ts[end - 1]! + step > now) end--;
  if (end - start === ts.length || end <= start) return resp;
  const cut = (s: { name: string; values: number[] }) => ({ ...s, values: s.values.slice(start, end) });
  return {
    ...resp,
    timestamps: ts.slice(start, end),
    series: resp.series.map(cut),
    ...(resp.previous ? { previous: resp.previous.map(cut) } : {}),
  };
}
