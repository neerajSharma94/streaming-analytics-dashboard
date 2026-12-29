import { funnelConversions, type FunnelResponse } from '@driftline/shared';
import { tsParam, type QueryRunner } from './db.js';

export interface FunnelParams {
  projectId: number;
  from: number;
  to: number;
  steps: string[];
  windowMinutes: number;
}

/**
 * Ordered, time-boxed conversion funnel. For each user, step 1 is their first
 * occurrence in the range; each next step must happen after the previous one
 * and within `windowMinutes` of step 1.
 *
 * One index range scan on (project_id, event, ts) pulls only the funnel's
 * events into a materialized CTE; the step chain then hash-joins against that
 * set on distinct_id. Per-user index probes are deliberately avoided: on
 * compressed chunks every probe decompresses a whole segment. The planner
 * can't estimate rows coming out of a CTE and would pick quadratic nested
 * loops, so the query runs with nested loops and plan-level sorts disabled
 * (hash joins + hash aggregates) and a larger work_mem; see funnel().
 *
 * Params: $1 project, $2 from, $3 to, $4.. step names, then window minutes, then the step array.
 */
export function buildFunnelSql(stepCount: number): string {
  const win = `make_interval(mins => $${stepCount + 4})`;
  const ctes: string[] = [
    `ev AS MATERIALIZED (
      SELECT distinct_id, event, ts
      FROM events
      WHERE project_id = $1 AND event = ANY($${stepCount + 5}::text[])
        AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)} + ${win})`,
    `s1 AS (
      SELECT distinct_id, min(ts) AS t1, min(ts) AS t
      FROM ev
      WHERE event = $4 AND ts < ${tsParam(3)}
      GROUP BY distinct_id)`,
  ];
  for (let i = 2; i <= stepCount; i++) {
    ctes.push(`s${i} AS (
      SELECT p.distinct_id, p.t1, min(e.ts) AS t, min(e.ts) - p.t AS dt
      FROM s${i - 1} p
      JOIN ev e ON e.distinct_id = p.distinct_id AND e.event = $${i + 3}
       AND e.ts > p.t AND e.ts <= p.t1 + ${win}
      GROUP BY p.distinct_id, p.t1, p.t)`);
  }
  const selects = Array.from({ length: stepCount }, (_, k) => {
    const i = k + 1;
    const median =
      i === 1 ? 'NULL::float8' : `(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM dt)) FROM s${i})::float8`;
    return `SELECT ${i} AS step, (SELECT count(*) FROM s${i})::float8 AS users, ${median} AS median_s`;
  });
  return `WITH ${ctes.join(',\n')}\n${selects.join('\nUNION ALL\n')}\nORDER BY step`;
}

export async function funnel(q: QueryRunner, p: FunnelParams): Promise<FunnelResponse> {
  const rows = await q.queryWithSettings<{ step: number; users: number; median_s: number | null }>(
    `funnel_${p.steps.length}_steps`,
    { enable_nestloop: 'off', enable_sort: 'off', work_mem: '64MB' },
    buildFunnelSql(p.steps.length),
    [p.projectId, p.from, p.to, ...p.steps, p.windowMinutes, p.steps],
  );
  const steps = p.steps.map((event, i) => ({
    event,
    users: rows[i]?.users ?? 0,
    medianSecondsFromPrevious: rows[i]?.median_s ?? null,
  }));
  return { windowMinutes: p.windowMinutes, steps: funnelConversions(steps) };
}
