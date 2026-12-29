import type { FunnelStepResult, RetentionCohort } from './api-types.js';

/** Turn raw per-step user counts into conversion figures. */
export function funnelConversions(
  steps: readonly { event: string; users: number; medianSecondsFromPrevious: number | null }[],
): FunnelStepResult[] {
  const first = steps[0]?.users ?? 0;
  return steps.map((s, i) => {
    const prev = i === 0 ? s.users : (steps[i - 1]?.users ?? 0);
    return {
      event: s.event,
      users: s.users,
      conversion: first === 0 ? 0 : s.users / first,
      stepConversion: i === 0 ? 1 : prev === 0 ? 0 : s.users / prev,
      medianSecondsFromPrevious: i === 0 ? null : s.medianSecondsFromPrevious,
    };
  });
}

/** Retention matrix as fractions of the cohort size; null where the period is still in the future. */
export function retentionRates(cohorts: readonly RetentionCohort[]): (number | null)[][] {
  const maxLen = Math.max(0, ...cohorts.map((c) => c.retained.length));
  return cohorts.map((c) =>
    Array.from({ length: maxLen }, (_, i) => {
      const v = c.retained[i];
      if (v === undefined) return null;
      return c.size === 0 ? 0 : v / c.size;
    }),
  );
}

/** Size-weighted average retention per period offset across cohorts that have data. */
export function averageRetention(cohorts: readonly RetentionCohort[]): (number | null)[] {
  const maxLen = Math.max(0, ...cohorts.map((c) => c.retained.length));
  return Array.from({ length: maxLen }, (_, i) => {
    let users = 0;
    let base = 0;
    for (const c of cohorts) {
      const v = c.retained[i];
      if (v === undefined) continue;
      users += v;
      base += c.size;
    }
    return base === 0 ? null : users / base;
  });
}
