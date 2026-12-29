import { windowize, windowsNeeded, type AlertRuleConfig } from '@driftline/shared';
import type { Pool } from './pool.js';

type RuleLike = Pick<AlertRuleConfig, 'metric' | 'windowMinutes' | 'condition'>;

/**
 * Window values for a rule, oldest first, ending at the last complete minute
 * before `now` (the current minute is still filling up and would look like a
 * drop). `minWindows` asks for extra history (the editor's preview chart);
 * evaluation only looks at the windows it needs. Event counts come from the
 * events_1m continuous aggregate; unique users need raw rows, because distinct
 * counts can't be summed across minutes.
 */
export async function fetchRuleWindows(
  pool: Pool,
  projectId: number,
  rule: RuleLike,
  now: number,
  minWindows = 0,
): Promise<{ end: number; windows: number[] }> {
  const end = Math.floor(now / 60_000) * 60_000;
  const n = Math.max(windowsNeeded(rule.condition), minWindows);
  const start = end - n * rule.windowMinutes * 60_000;
  const event = rule.metric.event;

  if (rule.metric.type === 'event_count') {
    const r = await pool.query<{ t: number; v: number }>(
      `SELECT (extract(epoch FROM bucket) * 1000)::float8 AS t, sum(events)::float8 AS v
       FROM events_1m
       WHERE project_id = $1 AND bucket >= to_timestamp($2 / 1000.0) AND bucket < to_timestamp($3 / 1000.0)
         AND ($4::text IS NULL OR event = $4)
       GROUP BY bucket`,
      [projectId, start, end, event],
    );
    return { end, windows: windowize(r.rows, end, rule.windowMinutes, n) };
  }

  const r = await pool.query<{ w: number; v: number }>(
    `SELECT floor(extract(epoch FROM ts - to_timestamp($2 / 1000.0)) / ($5 * 60))::int AS w,
            count(DISTINCT distinct_id)::float8 AS v
     FROM events
     WHERE project_id = $1 AND ts >= to_timestamp($2 / 1000.0) AND ts < to_timestamp($3 / 1000.0)
       AND ($4::text IS NULL OR event = $4)
     GROUP BY 1`,
    [projectId, start, end, event, rule.windowMinutes],
  );
  const windows = new Array<number>(n).fill(0);
  for (const row of r.rows) if (row.w >= 0 && row.w < n) windows[row.w] = row.v;
  return { end, windows };
}
