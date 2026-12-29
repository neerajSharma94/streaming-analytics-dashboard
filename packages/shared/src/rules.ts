import { COMPARATOR_LABEL, type AlertCondition, type AlertRuleConfig, type AlertState } from './alerts.js';
import { mean, stddev, zScore } from './stats.js';

export interface RuleEvaluation {
  /** Value of the most recent complete window. */
  value: number;
  /** Whether the condition holds for that window. */
  breached: boolean;
  /** z-score for anomaly rules. */
  score: number | null;
  baselineMean: number | null;
  baselineStd: number | null;
  /** Why the rule did not evaluate (e.g. not enough history). */
  skipped: string | null;
  message: string;
}

type RuleLike = Pick<AlertRuleConfig, 'name' | 'metric' | 'windowMinutes' | 'condition'>;

/** How many consecutive windows the rule needs (oldest first, current last). */
export function windowsNeeded(condition: AlertCondition): number {
  return condition.kind === 'threshold' ? 1 : condition.baselineWindows + 1;
}

function metricLabel(rule: RuleLike, value: number): string {
  const one = value === 1;
  const what = rule.metric.type === 'unique_users' ? (one ? 'unique user' : 'unique users') : one ? 'event' : 'events';
  return `${what}${rule.metric.event ? ` of "${rule.metric.event}"` : ''} in ${rule.windowMinutes}m`;
}

function compare(value: number, comparator: 'gt' | 'gte' | 'lt' | 'lte', threshold: number): boolean {
  switch (comparator) {
    case 'gt':
      return value > threshold;
    case 'gte':
      return value >= threshold;
    case 'lt':
      return value < threshold;
    case 'lte':
      return value <= threshold;
  }
}

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(2));

/**
 * Pure evaluation of one rule against a series of window values
 * (oldest → newest; the last element is the window being judged).
 */
export function evaluateRule(rule: RuleLike, windows: readonly number[]): RuleEvaluation {
  const c = rule.condition;
  const value = windows.at(-1) ?? 0;
  const base = { value, score: null, baselineMean: null, baselineStd: null, skipped: null };

  if (c.kind === 'threshold') {
    const breached = compare(value, c.comparator, c.value);
    return {
      ...base,
      breached,
      message: `${rule.name}: ${fmt(value)} ${metricLabel(rule, value)} (threshold ${COMPARATOR_LABEL[c.comparator]} ${fmt(c.value)})`,
    };
  }

  const baseline = windows.slice(Math.max(0, windows.length - 1 - c.baselineWindows), -1);
  if (baseline.length < Math.min(4, c.baselineWindows)) {
    return { ...base, breached: false, skipped: 'not enough history', message: `${rule.name}: waiting for baseline` };
  }
  const m = mean(baseline);
  const sd = stddev(baseline);
  const z = zScore(value, baseline);
  // Noise floor: a jump from 1 to 4 events is a huge z-score and means nothing.
  const quiet = Math.max(value, m) < c.minCount;
  const directional = c.direction === 'both' ? Math.abs(z) : c.direction === 'up' ? z : -z;
  const breached = !quiet && directional >= c.zThreshold;
  const zText = Number.isFinite(z) ? z.toFixed(1) : z > 0 ? '+∞' : '−∞';
  return {
    value,
    breached,
    score: Number.isFinite(z) ? z : z > 0 ? 99 : -99,
    baselineMean: m,
    baselineStd: sd,
    skipped: quiet ? 'below noise floor' : null,
    message: `${rule.name}: ${fmt(value)} ${metricLabel(rule, value)}, z = ${zText} vs baseline ${fmt(m)} ± ${fmt(sd)}`,
  };
}

export type Transition = 'fired' | 'resolved' | 'suppressed' | null;

/**
 * State machine: ok → firing raises a notification unless the rule fired
 * within its cooldown (then it is suppressed and stays ok, so it can fire once
 * the cooldown passes); firing → ok resolves.
 */
export function nextState(
  prev: { state: AlertState; lastTriggeredAt: number | null },
  breached: boolean,
  now: number,
  cooldownMinutes: number,
): { state: AlertState; transition: Transition } {
  if (prev.state === 'ok' && breached) {
    const inCooldown = prev.lastTriggeredAt !== null && now - prev.lastTriggeredAt < cooldownMinutes * 60_000;
    return inCooldown ? { state: 'ok', transition: 'suppressed' } : { state: 'firing', transition: 'fired' };
  }
  if (prev.state === 'firing' && !breached) return { state: 'ok', transition: 'resolved' };
  return { state: prev.state, transition: null };
}

/**
 * Fold per-minute counts into `count` consecutive windows of `windowMinutes`
 * ending (exclusive) at `end`. Missing minutes count as zero.
 */
export function windowize(
  perMinute: readonly { t: number; v: number }[],
  end: number,
  windowMinutes: number,
  count: number,
): number[] {
  const w = windowMinutes * 60_000;
  const start = end - count * w;
  const out = new Array<number>(count).fill(0);
  for (const { t, v } of perMinute) {
    if (t < start || t >= end) continue;
    const i = Math.floor((t - start) / w);
    out[i] = (out[i] ?? 0) + v;
  }
  return out;
}
