import { describe, expect, it } from 'vitest';
import { mean, pctChange, quantile, rollingSum, stddev, zScore, fillBuckets, pickInterval, bucketStart } from '../src/index.js';

describe('stats', () => {
  it('mean / sample stddev', () => {
    expect(mean([2, 4, 4, 4, 5, 5, 7, 9])).toBe(5);
    expect(stddev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stddev([5])).toBe(0);
    expect(Number.isNaN(mean([]))).toBe(true);
  });

  it('z-score against a baseline', () => {
    const baseline = [100, 110, 90, 105, 95];
    expect(zScore(100, baseline)).toBeCloseTo(0, 5);
    expect(zScore(150, baseline)).toBeCloseTo((150 - 100) / stddev(baseline), 5);
  });

  it('z-score of a flat baseline is 0 or ±Infinity, never NaN', () => {
    expect(zScore(3, [3, 3, 3])).toBe(0);
    expect(zScore(4, [3, 3, 3])).toBe(Infinity);
    expect(zScore(2, [3, 3, 3])).toBe(-Infinity);
    expect(zScore(5, [])).toBe(0);
  });

  it('quantiles interpolate like numpy', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(quantile(xs, 0.5)).toBe(5.5);
    expect(quantile(xs, 0.95)).toBeCloseTo(9.55, 5);
    expect(quantile([42], 0.99)).toBe(42);
  });

  it('rolling sums', () => {
    expect(rollingSum([1, 2, 3, 4, 5], 2)).toEqual([3, 5, 7, 9]);
    expect(rollingSum([1, 2], 3)).toEqual([]);
    expect(() => rollingSum([1], 0)).toThrow();
  });

  it('percent change handles a zero base', () => {
    expect(pctChange(150, 100)).toBe(50);
    expect(pctChange(0, 0)).toBe(0);
    expect(pctChange(5, 0)).toBeNull();
  });
});

describe('time buckets', () => {
  it('picks the finest interval under the point budget', () => {
    expect(pickInterval(60 * 60_000)).toBe('1m');
    expect(pickInterval(24 * 3_600_000)).toBe('5m');
    expect(pickInterval(7 * 86_400_000)).toBe('1h');
    expect(pickInterval(90 * 86_400_000)).toBe('1d');
  });

  it('fills gaps with zeros and aligns to bucket starts', () => {
    const from = Date.UTC(2026, 0, 1, 10, 0, 30);
    const to = Date.UTC(2026, 0, 1, 10, 5);
    const t0 = bucketStart(from, '1m');
    const { t, v } = fillBuckets([{ t: t0 + 120_000, v: 7 }], from, to, '1m');
    expect(t).toHaveLength(5);
    expect(t[0]).toBe(Date.UTC(2026, 0, 1, 10, 0));
    expect(v).toEqual([0, 0, 7, 0, 0]);
  });
});
