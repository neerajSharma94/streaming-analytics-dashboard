import { bucketStart, INTERVAL_MS, type Interval, type Series, type TimeseriesResponse } from '@driftline/shared';
import { DIMENSION_COLUMN, tsParam, type Filter, type QueryRunner } from './db.js';

export interface TimeseriesParams {
  projectId: number;
  from: number;
  to: number;
  interval: Interval;
  metric: 'events' | 'users' | 'sessions';
  /** Up to five event names, one series each. Empty = all events as one series. */
  events: string[];
  filter?: Filter | undefined;
  compare?: boolean;
}

const PG_INTERVAL: Record<Interval, string> = {
  '1m': '1 minute',
  '5m': '5 minutes',
  '15m': '15 minutes',
  '1h': '1 hour',
  '1d': '1 day',
};

interface Row {
  t: number;
  name: string;
  v: number;
}

/**
 * Picks the cheapest source that can answer exactly:
 *   events, no filter, sub-hour buckets → events_1m (continuous aggregate)
 *   events, no filter, hour/day buckets → events_1h (hierarchical aggregate)
 *   distinct users or a dimension filter → raw hypertable (chunk-pruned by time)
 *   sessions → sessions rollup
 */
export function chooseSource(p: Pick<TimeseriesParams, 'metric' | 'filter' | 'interval'>): TimeseriesResponse['source'] | 'sessions' {
  if (p.metric === 'sessions') return 'sessions';
  if (p.metric === 'users' || p.filter) return 'raw';
  return INTERVAL_MS[p.interval] >= INTERVAL_MS['1h'] ? 'events_1h' : 'events_1m';
}

async function fetchRows(q: QueryRunner, p: TimeseriesParams, from: number, to: number): Promise<Row[]> {
  const source = chooseSource(p);
  const params: unknown[] = [p.projectId, from, to, PG_INTERVAL[p.interval]];
  const byEvent = p.events.length > 0;
  let eventClause = '';
  if (byEvent) {
    params.push(p.events);
    eventClause = `AND event = ANY($${params.length})`;
  }
  const nameExpr = byEvent ? 'event' : `'all'`;

  if (source === 'events_1m' || source === 'events_1h') {
    return q.query<Row>(
      `timeseries_${source}`,
      `SELECT (extract(epoch FROM time_bucket($4::interval, bucket)) * 1000)::float8 AS t, ${nameExpr} AS name,
              sum(events)::float8 AS v
       FROM ${source}
       WHERE project_id = $1 AND bucket >= ${tsParam(2)} AND bucket < ${tsParam(3)} ${eventClause}
       GROUP BY 1, 2`,
      params,
    );
  }
  if (source === 'sessions') {
    return q.query<Row>(
      'timeseries_sessions',
      `SELECT (extract(epoch FROM time_bucket($4::interval, started_at)) * 1000)::float8 AS t, 'sessions' AS name,
              count(*)::float8 AS v
       FROM sessions
       WHERE project_id = $1 AND started_at >= ${tsParam(2)} AND started_at < ${tsParam(3)}
       GROUP BY 1`,
      params.slice(0, 4),
    );
  }
  let filterClause = '';
  if (p.filter) {
    params.push(p.filter.value);
    filterClause = `AND ${DIMENSION_COLUMN[p.filter.dimension]} = $${params.length}`;
  }
  const agg = p.metric === 'users' ? 'count(DISTINCT distinct_id)' : 'count(*)';
  return q.query<Row>(
    `timeseries_raw_${p.metric}`,
    `SELECT (extract(epoch FROM time_bucket($4::interval, ts)) * 1000)::float8 AS t, ${nameExpr} AS name,
            ${agg}::float8 AS v
     FROM events
     WHERE project_id = $1 AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)} ${eventClause} ${filterClause}
     GROUP BY 1, 2`,
    params,
  );
}

function densify(rows: Row[], axis: number[], names: string[], shift = 0): Series[] {
  const index = new Map(axis.map((t, i) => [t, i]));
  const series = new Map(names.map((n) => [n, new Array<number>(axis.length).fill(0)]));
  for (const r of rows) {
    const i = index.get(r.t + shift);
    const s = series.get(r.name);
    if (i !== undefined && s) s[i] = r.v;
  }
  return names.map((name) => ({ name, values: series.get(name)! }));
}

export async function timeseries(q: QueryRunner, p: TimeseriesParams): Promise<TimeseriesResponse> {
  const step = INTERVAL_MS[p.interval];
  const from = bucketStart(p.from, p.interval);
  const to = p.to;
  const axis: number[] = [];
  for (let t = from; t < to; t += step) axis.push(t);
  const names = p.metric === 'sessions' ? ['sessions'] : p.events.length ? p.events : ['all'];
  const span = axis.length * step;

  const [rows, prevRows] = await Promise.all([
    fetchRows(q, p, from, to),
    p.compare ? fetchRows(q, p, from - span, from) : Promise.resolve(null),
  ]);
  const source = chooseSource(p);
  return {
    interval: p.interval,
    from,
    to,
    timestamps: axis,
    series: densify(rows, axis, names),
    ...(prevRows ? { previous: densify(prevRows, axis, names, span) } : {}),
    source: source === 'sessions' ? 'raw' : source,
  };
}
