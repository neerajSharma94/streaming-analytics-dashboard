import { describe, expect, it } from 'vitest';
import { alertRuleInputSchema, evaluateRule, nextState, windowize, windowsNeeded, type AlertRuleConfig } from '../src/index.js';

const threshold = alertRuleInputSchema.parse({
  name: 'Errors',
  metric: { type: 'event_count', event: 'checkout_error' },
  windowMinutes: 5,
  condition: { kind: 'threshold', comparator: 'gt', value: 25 },
});

const anomaly = (overrides: Partial<Extract<AlertRuleConfig['condition'], { kind: 'anomaly' }>> = {}) =>
  alertRuleInputSchema.parse({
    name: 'Traffic',
    metric: { type: 'event_count', event: '$pageview' },
    windowMinutes: 5,
    condition: { kind: 'anomaly', zThreshold: 3, baselineWindows: 12, direction: 'both', minCount: 10, ...overrides },
  });

const steady = [100, 104, 96, 101, 99, 103, 97, 100, 102, 98, 101, 99];

describe('rule schema', () => {
  it('applies defaults and validates webhooks', () => {
    expect(threshold.cooldownMinutes).toBe(10);
    expect(threshold.webhookUrl).toBeNull();
    expect(alertRuleInputSchema.safeParse({ ...threshold, webhookUrl: 'ftp://x' }).success).toBe(false);
    expect(alertRuleInputSchema.safeParse({ ...threshold, windowMinutes: 0 }).success).toBe(false);
  });
});

describe('evaluateRule: threshold', () => {
  it.each([
    ['gt', 26, true],
    ['gt', 25, false],
    ['gte', 25, true],
    ['lt', 24, true],
    ['lte', 25, true],
    ['lte', 26, false],
  ] as const)('%s with value %d → %s', (comparator, value, breached) => {
    const rule = { ...threshold, condition: { kind: 'threshold' as const, comparator, value: 25 } };
    expect(evaluateRule(rule, [value]).breached).toBe(breached);
  });

  it('describes what it saw', () => {
    expect(evaluateRule(threshold, [1234]).message).toBe('Errors: 1,234 events of "checkout_error" in 5m (threshold > 25)');
    expect(evaluateRule(threshold, [1]).message).toBe('Errors: 1 event of "checkout_error" in 5m (threshold > 25)');
  });

  it('treats an empty series as zero', () => {
    expect(evaluateRule({ ...threshold, condition: { kind: 'threshold', comparator: 'lt', value: 1 } }, []).breached).toBe(true);
  });
});

describe('evaluateRule: z-score anomaly', () => {
  it('needs baselineWindows + 1 windows', () => {
    expect(windowsNeeded(anomaly().condition)).toBe(13);
    expect(windowsNeeded(threshold.condition)).toBe(1);
  });

  it('stays quiet within normal variation', () => {
    const r = evaluateRule(anomaly(), [...steady, 103]);
    expect(r.breached).toBe(false);
    expect(Math.abs(r.score!)).toBeLessThan(3);
    expect(r.baselineMean).toBeCloseTo(100, 0);
  });

  it('fires on a spike and on a drop when direction is both', () => {
    const spike = evaluateRule(anomaly(), [...steady, 180]);
    expect(spike.breached).toBe(true);
    expect(spike.score!).toBeGreaterThan(3);
    expect(spike.message).toMatch(/z = \d+\.\d vs baseline 100/);
    expect(evaluateRule(anomaly(), [...steady, 20]).breached).toBe(true);
  });

  it('respects direction', () => {
    expect(evaluateRule(anomaly({ direction: 'up' }), [...steady, 20]).breached).toBe(false);
    expect(evaluateRule(anomaly({ direction: 'down' }), [...steady, 180]).breached).toBe(false);
    expect(evaluateRule(anomaly({ direction: 'down' }), [...steady, 20]).breached).toBe(true);
  });

  it('ignores huge z-scores below the noise floor', () => {
    const r = evaluateRule(anomaly({ minCount: 10 }), [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 6]);
    expect(r.breached).toBe(false);
    expect(r.skipped).toBe('below noise floor');
  });

  it('handles a perfectly flat baseline without NaN', () => {
    const r = evaluateRule(anomaly(), [...Array(12).fill(50), 80]);
    expect(r.breached).toBe(true);
    expect(r.score).toBe(99);
    expect(evaluateRule(anomaly(), [...Array(12).fill(50), 50]).breached).toBe(false);
  });

  it('skips until there is enough history', () => {
    const r = evaluateRule(anomaly(), [100, 500]);
    expect(r).toMatchObject({ breached: false, skipped: 'not enough history' });
  });
});

describe('nextState', () => {
  const now = 1_000_000_000;
  it('fires, holds, then resolves', () => {
    expect(nextState({ state: 'ok', lastTriggeredAt: null }, true, now, 10)).toEqual({ state: 'firing', transition: 'fired' });
    expect(nextState({ state: 'firing', lastTriggeredAt: now }, true, now + 60_000, 10)).toEqual({ state: 'firing', transition: null });
    expect(nextState({ state: 'firing', lastTriggeredAt: now }, false, now + 60_000, 10)).toEqual({ state: 'ok', transition: 'resolved' });
  });

  it('suppresses re-firing inside the cooldown, then allows it', () => {
    const prev = { state: 'ok' as const, lastTriggeredAt: now };
    expect(nextState(prev, true, now + 5 * 60_000, 10)).toEqual({ state: 'ok', transition: 'suppressed' });
    expect(nextState(prev, true, now + 10 * 60_000, 10)).toEqual({ state: 'firing', transition: 'fired' });
  });

  it('does nothing while ok and not breached', () => {
    expect(nextState({ state: 'ok', lastTriggeredAt: null }, false, now, 10)).toEqual({ state: 'ok', transition: null });
  });
});

describe('windowize', () => {
  it('folds minutes into aligned windows and zero-fills gaps', () => {
    const end = 60 * 60_000; // minute 60
    const rows = [
      { t: 40 * 60_000, v: 3 }, // window 0 of [40,50)
      { t: 49 * 60_000, v: 2 },
      { t: 55 * 60_000, v: 7 }, // window 1 of [50,60)
      { t: 60 * 60_000, v: 99 }, // at end: excluded (partial minute)
      { t: 10 * 60_000, v: 99 }, // before start: excluded
    ];
    expect(windowize(rows, end, 10, 2)).toEqual([5, 7]);
    expect(windowize([], end, 5, 3)).toEqual([0, 0, 0]);
  });
});
