import { describe, expect, it } from 'vitest';
import type { TimeseriesResponse } from '@driftline/shared';
import { completeBuckets } from './series';

const MIN5 = 300_000;
const T = 1_800_000_000_000; // aligned to 5 minutes

function resp(from: number, buckets: number): TimeseriesResponse {
  const timestamps = Array.from({ length: buckets }, (_, i) => Math.floor(from / MIN5) * MIN5 + i * MIN5);
  return {
    interval: '5m',
    from,
    to: from + buckets * MIN5,
    timestamps,
    series: [{ name: 'all', values: timestamps.map((_, i) => 100 + i) }],
    previous: [{ name: 'all', values: timestamps.map((_, i) => 200 + i) }],
    source: 'events_1m',
  };
}

describe('completeBuckets', () => {
  it('drops the bucket that is still filling and a leading partial bucket', () => {
    const from = T + 60_000; // range starts 1 minute into the first bucket
    const r = resp(from, 6); // buckets T .. T+25m
    const now = T + 5 * MIN5 + 120_000; // 2 minutes into the last bucket
    const out = completeBuckets(r, now);
    expect(out.timestamps).toEqual([T + MIN5, T + 2 * MIN5, T + 3 * MIN5, T + 4 * MIN5]);
    expect(out.series[0]!.values).toEqual([101, 102, 103, 104]);
    expect(out.previous![0]!.values).toEqual([201, 202, 203, 204]);
  });

  it('keeps a bucket that ends exactly now', () => {
    const r = resp(T, 3);
    const out = completeBuckets(r, T + 3 * MIN5);
    expect(out.timestamps).toHaveLength(3);
    expect(out).toBe(r);
  });

  it('never trims everything away', () => {
    const r = resp(T + 1, 1);
    expect(completeBuckets(r, T + 1000)).toBe(r);
  });
});
