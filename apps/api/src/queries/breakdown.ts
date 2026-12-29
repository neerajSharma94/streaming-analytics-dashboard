import type { BreakdownResponse, BreakdownRow } from '@driftline/shared';
import { DIMENSION_COLUMN, tsParam, type DimensionKey, type Filter, type QueryRunner } from './db.js';

export interface BreakdownParams {
  projectId: number;
  from: number;
  to: number;
  dimension: DimensionKey;
  event?: string | undefined;
  filter?: Filter | undefined;
  limit: number;
}

const ROLLUP: Record<DimensionKey, string> = {
  path: 'pages_1h',
  referrer: 'referrers_1h',
  country: 'audience_1h',
  device: 'audience_1h',
  browser: 'audience_1h',
  os: 'audience_1h',
  event: 'events_1h',
};

const HOUR = 3_600_000;
/** Below this range the raw hypertable is both fast and exact to the minute. */
export const RAW_BREAKDOWN_MAX_RANGE = 6 * HOUR;

interface Row {
  key: string | null;
  events: number;
  users?: number;
  total: number;
}

/**
 * Top-N values of a dimension. Short ranges (and filtered queries) scan raw
 * rows; long ranges read the hourly rollups for event counts (hour-aligned)
 * and compute distinct users only for the returned keys.
 */
export async function breakdown(q: QueryRunner, p: BreakdownParams): Promise<BreakdownResponse> {
  const col = DIMENSION_COLUMN[p.dimension];
  const useRaw = p.to - p.from <= RAW_BREAKDOWN_MAX_RANGE || p.filter !== undefined;
  const params: unknown[] = [p.projectId, p.from, p.to, p.limit + 1];
  let where = '';
  if (p.event && p.dimension !== 'event') {
    params.push(p.event);
    where += ` AND event = $${params.length}`;
  }

  let rows: Row[];
  if (useRaw) {
    if (p.filter) {
      params.push(p.filter.value);
      where += ` AND ${DIMENSION_COLUMN[p.filter.dimension]} = $${params.length}`;
    }
    rows = await q.query<Row>(
      `breakdown_raw_${p.dimension}`,
      `SELECT ${col} AS key, count(*)::float8 AS events, count(DISTINCT distinct_id)::float8 AS users,
              sum(count(*)) OVER ()::float8 AS total
       FROM events
       WHERE project_id = $1 AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)} ${where}
       GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT $4`,
      params,
    );
  } else {
    const from = Math.floor(p.from / HOUR) * HOUR;
    const to = Math.ceil(p.to / HOUR) * HOUR;
    params[1] = from;
    params[2] = to;
    rows = await q.query<Row>(
      `breakdown_rollup_${p.dimension}`,
      `SELECT ${col} AS key, sum(events)::float8 AS events, sum(sum(events)) OVER ()::float8 AS total
       FROM ${ROLLUP[p.dimension]}
       WHERE project_id = $1 AND bucket >= ${tsParam(2)} AND bucket < ${tsParam(3)} ${where}
       GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT $4`,
      params,
    );
    const keys = rows.slice(0, p.limit).map((r) => r.key);
    if (keys.length > 0) {
      const userParams: unknown[] = [p.projectId, from, to, keys.filter((k) => k !== null)];
      let uwhere = '';
      if (p.event && p.dimension !== 'event') {
        userParams.push(p.event);
        uwhere = ` AND event = $${userParams.length}`;
      }
      const users = await q.query<{ key: string | null; users: number }>(
        `breakdown_users_${p.dimension}`,
        `SELECT ${col} AS key, count(DISTINCT distinct_id)::float8 AS users
         FROM events
         WHERE project_id = $1 AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)} ${uwhere}
           AND (${col} = ANY($4) ${keys.includes(null) ? `OR ${col} IS NULL` : ''})
         GROUP BY 1`,
        userParams,
      );
      const map = new Map(users.map((u) => [u.key, u.users]));
      for (const r of rows) r.users = map.get(r.key) ?? 0;
    }
  }

  const truncated = rows.length > p.limit;
  const out: BreakdownRow[] = rows.slice(0, p.limit).map((r) => ({
    key: r.key ?? (p.dimension === 'referrer' ? '(direct)' : '(none)'),
    events: r.events,
    users: r.users ?? 0,
  }));
  return { dimension: p.dimension, rows: out, totalEvents: rows[0]?.total ?? 0, truncated };
}
