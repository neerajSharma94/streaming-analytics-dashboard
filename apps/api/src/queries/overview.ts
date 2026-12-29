import { pctChange } from '@driftline/shared';
import { tsParam, type QueryRunner } from './db.js';

export interface OverviewStats {
  events: number;
  pageviews: number;
  visitors: number;
  sessions: number;
  bounceRate: number | null;
  avgSessionSeconds: number | null;
}

export interface OverviewResponse {
  current: OverviewStats;
  previous: OverviewStats;
  change: Record<keyof OverviewStats, number | null>;
}

async function stats(q: QueryRunner, projectId: number, from: number, to: number): Promise<OverviewStats> {
  const [s, e] = await Promise.all([
    q.query<{ sessions: number; visitors: number; pageviews: number; bounce: number | null; avg_s: number | null }>(
      'overview_sessions',
      `SELECT count(*)::float8 AS sessions,
              count(DISTINCT distinct_id)::float8 AS visitors,
              coalesce(sum(pageviews), 0)::float8 AS pageviews,
              avg((pageviews <= 1)::int)::float8 AS bounce,
              avg(extract(epoch FROM ended_at - started_at))::float8 AS avg_s
       FROM sessions WHERE project_id = $1 AND started_at >= ${tsParam(2)} AND started_at < ${tsParam(3)}`,
      [projectId, from, to],
    ),
    q.query<{ events: number }>(
      'overview_events',
      `SELECT coalesce(sum(events), 0)::float8 AS events FROM events_1m
       WHERE project_id = $1 AND bucket >= ${tsParam(2)} AND bucket < ${tsParam(3)}`,
      [projectId, from, to],
    ),
  ]);
  const r = s[0]!;
  return {
    events: e[0]?.events ?? 0,
    pageviews: r.pageviews,
    visitors: r.visitors,
    sessions: r.sessions,
    bounceRate: r.bounce,
    avgSessionSeconds: r.avg_s,
  };
}

/** Headline KPIs for a range and the equally long range before it. */
export async function overview(q: QueryRunner, projectId: number, from: number, to: number): Promise<OverviewResponse> {
  const span = to - from;
  const [current, previous] = await Promise.all([stats(q, projectId, from, to), stats(q, projectId, from - span, from)]);
  const keys = Object.keys(current) as (keyof OverviewStats)[];
  const change = Object.fromEntries(
    keys.map((k) => {
      const c = current[k];
      const p = previous[k];
      return [k, c === null || p === null ? null : pctChange(c, p)];
    }),
  ) as OverviewResponse['change'];
  return { current, previous, change };
}
