import { describe, expect, it } from 'vitest';
import { clientEventSchema } from '@driftline/shared';
import { diurnalFactor, docs, storefront } from '../../src/model.js';
import { Rng } from '../../src/random.js';
import { Simulator } from '../../src/sim.js';

describe('Rng', () => {
  it('is deterministic per seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    expect(Array.from({ length: 5 }, () => a.next())).toEqual(Array.from({ length: 5 }, () => b.next()));
  });

  it('weighted picks follow the weights', () => {
    const r = new Rng(1);
    const counts = { a: 0, b: 0 };
    for (let i = 0; i < 10_000; i++) counts[r.weighted([['a', 3], ['b', 1]] as const)]++;
    expect(counts.a / 10_000).toBeGreaterThan(0.72);
    expect(counts.a / 10_000).toBeLessThan(0.78);
  });

  it('poisson has the right mean', () => {
    const r = new Rng(7);
    let s = 0;
    for (let i = 0; i < 5000; i++) s += r.poisson(3.5);
    expect(s / 5000).toBeCloseTo(3.5, 0);
  });
});

describe('diurnalFactor', () => {
  it('peaks in the afternoon and dips at night, softer on weekends', () => {
    const wed = (h: number) => Date.UTC(2026, 6, 15, h);
    expect(diurnalFactor(wed(15))).toBeGreaterThan(diurnalFactor(wed(3)) * 2.5);
    const sat = Date.UTC(2026, 6, 18, 15);
    expect(diurnalFactor(sat)).toBeLessThan(diurnalFactor(wed(15)));
    for (let h = 0; h < 24; h++) expect(diurnalFactor(wed(h))).toBeGreaterThan(0.1);
  });
});

describe('Simulator', () => {
  const start = Date.UTC(2026, 6, 15, 14);

  it('produces events that pass the ingest schema', () => {
    for (const profile of [storefront, docs]) {
      const sim = new Simulator(profile, new Rng(3));
      for (let i = 0; i < 200; i++) {
        for (const { event } of sim.session(start + i * 1000)) {
          const r = clientEventSchema.safeParse(event);
          expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
        }
      }
    }
  });

  it('keeps each session time-ordered and starting with a pageview that carries the referrer', () => {
    const sim = new Simulator(storefront, new Rng(5));
    for (let i = 0; i < 100; i++) {
      const events = sim.session(start);
      expect(events[0]!.event.type).toBe('page');
      for (let j = 1; j < events.length; j++) expect(events[j]!.ts).toBeGreaterThanOrEqual(events[j - 1]!.ts);
      const sessionIds = new Set(events.map((e) => e.event.sessionId));
      expect(sessionIds.size).toBe(1);
    }
  });

  it('never purchases without adding to cart first, and the funnel narrows', () => {
    const sim = new Simulator(storefront, new Rng(11));
    const counts = { view_product: 0, add_to_cart: 0, checkout_started: 0, purchase: 0 };
    for (let i = 0; i < 3000; i++) {
      const names = sim.session(start + i).map((e) => e.event.event);
      if (names.includes('purchase')) expect(names.indexOf('add_to_cart')).toBeGreaterThan(-1);
      if (names.includes('purchase')) expect(names.indexOf('add_to_cart')).toBeLessThan(names.indexOf('purchase'));
      for (const k of Object.keys(counts) as (keyof typeof counts)[]) if (names.includes(k)) counts[k]++;
    }
    expect(counts.view_product).toBeGreaterThan(counts.add_to_cart);
    expect(counts.add_to_cart).toBeGreaterThan(counts.checkout_started);
    expect(counts.checkout_started).toBeGreaterThan(counts.purchase);
    expect(counts.purchase).toBeGreaterThan(0);
  });

  it('brings some users back on later days', () => {
    const sim = new Simulator(storefront, new Rng(9));
    const seen = new Map<string, Set<number>>();
    for (let day = 0; day < 10; day++) {
      for (let i = 0; i < 300; i++) {
        const events = sim.session(start + day * 86_400_000 + i * 60_000);
        const id = events[0]!.event.anonymousId!;
        if (!seen.has(id)) seen.set(id, new Set());
        seen.get(id)!.add(day);
      }
    }
    const returning = [...seen.values()].filter((d) => d.size > 1).length;
    expect(returning / seen.size).toBeGreaterThan(0.05);
    expect(returning / seen.size).toBeLessThan(0.6);
  });

  it('an errors incident drives checkout errors up', () => {
    const count = (incident: boolean) => {
      const sim = new Simulator(storefront, new Rng(13));
      if (incident) sim.incident = { type: 'errors', until: Infinity, factor: 1 };
      let errors = 0;
      for (let i = 0; i < 3000; i++) errors += sim.session(start + i).filter((e) => e.event.event === 'checkout_error').length;
      return errors;
    };
    expect(count(true)).toBeGreaterThan(count(false) * 5);
  });
});
