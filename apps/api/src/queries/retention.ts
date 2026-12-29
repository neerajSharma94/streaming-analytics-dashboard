import type { RetentionCohort, RetentionResponse } from '@driftline/shared';
import { tsParam, type QueryRunner } from './db.js';

export interface RetentionParams {
  projectId: number;
  from: number;
  to: number;
  period: 'day' | 'week';
  /** Event that puts a user into a cohort; null = any activity (uses the sessions rollup). */
  startEvent: string | null;
  /** Event that counts as "came back"; null = any activity. */
  returnEvent: string | null;
}

const PERIOD_MS = { day: 86_400_000, week: 7 * 86_400_000 } as const;

/**
 * Classic N-day/N-week retention: users are bucketed by the period of their
 * first qualifying event in range; retained[i] counts cohort members active
 * again i periods later. Weeks start Monday (time_bucket's default origin).
 * "Any activity" is answered from the sessions rollup (an order of magnitude
 * fewer rows than raw events).
 */
export async function retention(q: QueryRunner, p: RetentionParams): Promise<RetentionResponse> {
  const iv = p.period === 'day' ? '1 day' : '1 week';
  // Builds a source subquery, adding the event parameter only when it's used
  // (an unreferenced bind parameter has no inferable type in Postgres).
  const source = (event: string | null, params: unknown[]) => {
    if (event === null) {
      return `SELECT distinct_id, started_at AS ts FROM sessions WHERE project_id = $1 AND started_at >= ${tsParam(2)} AND started_at < ${tsParam(3)}`;
    }
    params.push(event);
    return `SELECT distinct_id, ts FROM events WHERE project_id = $1 AND event = $${params.length} AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)}`;
  };

  const params: unknown[] = [p.projectId, p.from, p.to];
  const firstSrc = source(p.startEvent, params);
  const activitySrc = source(p.returnEvent, params);
  const rows = await q.query<{ cohort: number; offset: number; users: number }>(
    `retention_${p.period}`,
    `WITH first AS (
       SELECT distinct_id, time_bucket('${iv}', min(ts)) AS cohort
       FROM (${firstSrc}) s GROUP BY distinct_id
     ),
     activity AS (
       SELECT DISTINCT distinct_id, time_bucket('${iv}', ts) AS period
       FROM (${activitySrc}) a
     )
     SELECT (extract(epoch FROM f.cohort) * 1000)::float8 AS cohort,
            round(extract(epoch FROM a.period - f.cohort) / ${PERIOD_MS[p.period] / 1000})::int AS "offset",
            count(*)::float8 AS users
     FROM first f JOIN activity a ON a.distinct_id = f.distinct_id AND a.period >= f.cohort
     GROUP BY 1, 2
     ORDER BY 1, 2`,
    params,
  );

  const sizeParams: unknown[] = [p.projectId, p.from, p.to];
  const sizeSrc = source(p.startEvent, sizeParams);
  const sizes = await q.query<{ cohort: number; size: number }>(
    `retention_${p.period}_sizes`,
    `SELECT (extract(epoch FROM cohort) * 1000)::float8 AS cohort, count(*)::float8 AS size FROM (
       SELECT distinct_id, time_bucket('${iv}', min(ts)) AS cohort FROM (${sizeSrc}) s GROUP BY distinct_id
     ) f GROUP BY 1 ORDER BY 1`,
    sizeParams,
  );

  const step = PERIOD_MS[p.period];
  const cohorts: RetentionCohort[] = sizes.map((s) => {
    // Periods that start at or after `to` are omitted (rendered as blank, not 0%);
    // a period cut short by `to` (e.g. today) is included.
    const periods = Math.max(1, Math.ceil((p.to - s.cohort) / step));
    return { start: s.cohort, size: s.size, retained: new Array<number>(periods).fill(0) };
  });
  const byStart = new Map(cohorts.map((c) => [c.start, c]));
  for (const r of rows) {
    const c = byStart.get(r.cohort);
    if (c && r.offset < c.retained.length) c.retained[r.offset] = r.users;
  }
  return { period: p.period, cohorts };
}
