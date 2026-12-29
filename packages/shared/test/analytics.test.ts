import { describe, expect, it } from 'vitest';
import { averageRetention, compareStreamIds, decodeStreamEntry, encodeStreamEntry, funnelConversions, retentionRates, type EnrichedEvent } from '../src/index.js';

describe('funnelConversions', () => {
  it('computes overall and step conversion', () => {
    const r = funnelConversions([
      { event: 'view', users: 1000, medianSecondsFromPrevious: null },
      { event: 'cart', users: 250, medianSecondsFromPrevious: 40 },
      { event: 'buy', users: 50, medianSecondsFromPrevious: 120 },
    ]);
    expect(r.map((s) => s.conversion)).toEqual([1, 0.25, 0.05]);
    expect(r.map((s) => s.stepConversion)).toEqual([1, 0.25, 0.2]);
    expect(r[0]?.medianSecondsFromPrevious).toBeNull();
  });

  it('handles an empty first step', () => {
    const r = funnelConversions([
      { event: 'a', users: 0, medianSecondsFromPrevious: null },
      { event: 'b', users: 0, medianSecondsFromPrevious: null },
    ]);
    expect(r[1]).toMatchObject({ conversion: 0, stepConversion: 0 });
  });
});

describe('retention', () => {
  const cohorts = [
    { start: 1, size: 100, retained: [100, 40, 30] },
    { start: 2, size: 50, retained: [50, 10] },
    { start: 3, size: 0, retained: [0] },
  ];
  it('produces a ragged matrix with nulls for future periods', () => {
    expect(retentionRates(cohorts)).toEqual([
      [1, 0.4, 0.3],
      [1, 0.2, null],
      [0, null, null],
    ]);
  });
  it('averages weighted by cohort size', () => {
    expect(averageRetention(cohorts)).toEqual([1, 50 / 150, 0.3]);
  });
});

describe('stream codec', () => {
  const event: EnrichedEvent = {
    projectId: 1,
    messageId: 'm-1',
    name: 'signup',
    type: 'track',
    distinctId: 'u',
    sessionId: null,
    ts: 1,
    receivedAt: 2,
    path: null,
    referrer: null,
    country: null,
    device: 'desktop',
    browser: 'Chrome',
    os: 'macOS',
    properties: { plan: 'pro' },
  };

  it('round-trips', () => {
    expect(decodeStreamEntry(encodeStreamEntry(event))).toEqual({ ok: true, event });
  });

  it('reports poison messages instead of throwing', () => {
    expect(decodeStreamEntry(['e', '{nope'])).toEqual({ ok: false, error: 'payload is not valid JSON' });
    expect(decodeStreamEntry(['x', '1']).ok).toBe(false);
    const bad = decodeStreamEntry(['e', JSON.stringify({ ...event, projectId: -1 })]);
    expect(bad.ok).toBe(false);
  });

  it('compares stream ids numerically', () => {
    expect(compareStreamIds('10-0', '9-5')).toBe(1);
    expect(compareStreamIds('9-10', '9-9')).toBe(1);
    expect(compareStreamIds('9-1', '9-1')).toBe(0);
    expect(compareStreamIds('1700000000000-0', '1700000000001-0')).toBe(-1);
  });
});
