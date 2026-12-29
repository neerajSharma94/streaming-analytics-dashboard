import { describe, expect, it } from 'vitest';
import { lttb, retentionView, sortFilter, toCsv } from './tasks';

describe('sortFilter', () => {
  const rows = [
    { key: '/pricing', events: 40, users: 30 },
    { key: '/', events: 100, users: 60 },
    { key: '/products/lamp', events: 40, users: 35 },
    { key: '/products/mug', events: 10, users: 9 },
  ];

  it('sorts by events descending with a stable key tie-break and computes shares', () => {
    const out = sortFilter({ rows, query: '', sortKey: 'events', dir: 'desc', totalEvents: 200 });
    expect(out.rows.map((r) => r.key)).toEqual(['/', '/pricing', '/products/lamp', '/products/mug']);
    expect(out.rows[0]!.share).toBeCloseTo(0.5);
    expect(out.matchedEvents).toBe(190);
  });

  it('filters case-insensitively and sorts by key ascending', () => {
    const out = sortFilter({ rows, query: ' PRODUCTS ', sortKey: 'key', dir: 'asc', totalEvents: 200 });
    expect(out.rows.map((r) => r.key)).toEqual(['/products/lamp', '/products/mug']);
    expect(out.matchedEvents).toBe(50);
  });

  it('does not mutate its input', () => {
    const copy = structuredClone(rows);
    sortFilter({ rows, query: '', sortKey: 'users', dir: 'asc', totalEvents: 0 });
    expect(rows).toEqual(copy);
  });
});

describe('toCsv', () => {
  it('quotes separators and neutralises spreadsheet formulas', () => {
    const csv = toCsv({ columns: ['key', 'events'], rows: [['a,b', 1], ['say "hi"', 2], ['=HYPERLINK("x")', 3], [null, 4]] });
    expect(csv.split('\r\n')).toEqual(['key,events', '"a,b",1', '"say ""hi""",2', `"'=HYPERLINK(""x"")",3`, ',4', '']);
  });
});

describe('retentionView', () => {
  it('turns counts into rates and a size-weighted average', () => {
    const v = retentionView([
      { start: 0, size: 100, retained: [100, 20, 10] },
      { start: 1, size: 50, retained: [50, 5] },
    ]);
    expect(v.rates[0]).toEqual([1, 0.2, 0.1]);
    expect(v.rates[1]![1]).toBeCloseTo(0.1);
    expect(v.average[1]).toBeCloseTo(25 / 150);
    expect(v.maxPeriods).toBe(3);
  });
});

describe('lttb', () => {
  const x = Array.from({ length: 1000 }, (_, i) => i);
  const y = x.map((i) => (i === 517 ? 500 : Math.sin(i / 20)));

  it('downsamples to the threshold, keeping endpoints and spikes', () => {
    const out = lttb({ x, y, threshold: 100 });
    expect(out.x).toHaveLength(100);
    expect(out.x[0]).toBe(0);
    expect(out.x.at(-1)).toBe(999);
    expect(out.y).toContain(500);
    expect([...out.x].sort((a, b) => a - b)).toEqual(out.x);
  });

  it('returns short series untouched', () => {
    expect(lttb({ x: [1, 2], y: [3, 4], threshold: 100 })).toEqual({ x: [1, 2], y: [3, 4] });
  });
});
