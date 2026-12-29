import type { EventRow, EventsPage, SessionTimeline } from '@driftline/shared';
import { DIMENSION_COLUMN, tsParam, type Filter, type QueryRunner } from './db.js';

export interface EventsQuery {
  projectId: number;
  from: number;
  to: number;
  event?: string | undefined;
  distinctId?: string | undefined;
  filter?: Filter | undefined;
  cursor?: string | undefined;
  limit: number;
}

interface RawEvent {
  message_id: string;
  event: string;
  distinct_id: string;
  session_id: string | null;
  ts: number;
  path: string | null;
  referrer: string | null;
  country: string | null;
  device: string;
  browser: string;
  os: string;
  properties: Record<string, unknown>;
}

const COLUMNS = `message_id, event, distinct_id, session_id, (extract(epoch FROM ts) * 1000)::float8 AS ts, path,
  referrer, country, device, browser, os, properties`;

export function toEventRow(r: RawEvent): EventRow {
  return {
    messageId: r.message_id,
    name: r.event,
    distinctId: r.distinct_id,
    sessionId: r.session_id,
    ts: r.ts,
    path: r.path,
    referrer: r.referrer,
    country: r.country,
    device: r.device,
    browser: r.browser,
    os: r.os,
    properties: r.properties,
  };
}

/** Opaque keyset cursor: (ts, message_id) of the last row seen. */
export function encodeCursor(ts: number, messageId: string): string {
  return Buffer.from(JSON.stringify([ts, messageId])).toString('base64url');
}

export function decodeCursor(cursor: string): [number, string] | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'string') return [v[0], v[1]];
  } catch {
    // fall through
  }
  return null;
}

/** Newest-first event listing with keyset pagination (stable under concurrent inserts, no OFFSET scans). */
export async function listEvents(q: QueryRunner, p: EventsQuery): Promise<EventsPage> {
  const params: unknown[] = [p.projectId, p.from, p.to, p.limit + 1];
  let where = '';
  if (p.event) {
    params.push(p.event);
    where += ` AND event = $${params.length}`;
  }
  if (p.distinctId) {
    params.push(p.distinctId);
    where += ` AND distinct_id = $${params.length}`;
  }
  if (p.filter) {
    params.push(p.filter.value);
    where += ` AND ${DIMENSION_COLUMN[p.filter.dimension]} = $${params.length}`;
  }
  const c = p.cursor ? decodeCursor(p.cursor) : null;
  if (c) {
    params.push(c[0], c[1]);
    where += ` AND (ts, message_id) < (${tsParam(params.length - 1)}, $${params.length})`;
  }
  const rows = await q.query<RawEvent>(
    'events_list',
    `SELECT ${COLUMNS} FROM events
     WHERE project_id = $1 AND ts >= ${tsParam(2)} AND ts < ${tsParam(3)} ${where}
     ORDER BY ts DESC, message_id DESC LIMIT $4`,
    params,
  );
  const page = rows.slice(0, p.limit).map(toEventRow);
  const last = page.at(-1);
  return { events: page, nextCursor: rows.length > p.limit && last ? encodeCursor(last.ts, last.messageId) : null };
}

export async function sessionTimeline(q: QueryRunner, projectId: number, sessionId: string): Promise<SessionTimeline | null> {
  const [session] = await q.query<{
    distinct_id: string;
    started: number;
    ended: number;
    country: string | null;
    device: string | null;
    browser: string | null;
    referrer: string | null;
  }>(
    'session_get',
    `SELECT distinct_id, (extract(epoch FROM started_at) * 1000)::float8 AS started,
            (extract(epoch FROM ended_at) * 1000)::float8 AS ended, country, device, browser, referrer
     FROM sessions WHERE project_id = $1 AND session_id = $2`,
    [projectId, sessionId],
  );
  if (!session) return null;
  const events = await q.query<RawEvent>(
    'session_events',
    `SELECT ${COLUMNS} FROM events
     WHERE project_id = $1 AND session_id = $2
       AND ts >= ${tsParam(3)} - interval '1 minute' AND ts <= ${tsParam(4)} + interval '1 minute'
     ORDER BY ts, message_id LIMIT 1000`,
    [projectId, sessionId, session.started, session.ended],
  );
  return {
    sessionId,
    distinctId: session.distinct_id,
    startedAt: session.started,
    endedAt: session.ended,
    country: session.country,
    device: session.device ?? 'unknown',
    browser: session.browser ?? 'Unknown',
    os: events[0]?.os ?? 'Unknown',
    referrer: session.referrer,
    events: events.map(toEventRow),
  };
}

export interface SessionSummary {
  sessionId: string;
  distinctId: string;
  startedAt: number;
  durationSeconds: number;
  events: number;
  pageviews: number;
  entryPath: string | null;
  exitPath: string | null;
  country: string | null;
  device: string | null;
  referrer: string | null;
}

export async function listSessions(q: QueryRunner, projectId: number, from: number, to: number, limit: number, distinctId?: string): Promise<SessionSummary[]> {
  const params: unknown[] = [projectId, from, to, limit];
  let where = '';
  if (distinctId) {
    params.push(distinctId);
    where = ` AND distinct_id = $${params.length}`;
  }
  const rows = await q.query<{
    session_id: string;
    distinct_id: string;
    started: number;
    duration: number;
    events: number;
    pageviews: number;
    entry_path: string | null;
    exit_path: string | null;
    country: string | null;
    device: string | null;
    referrer: string | null;
  }>(
    'sessions_list',
    `SELECT session_id, distinct_id, (extract(epoch FROM started_at) * 1000)::float8 AS started,
            extract(epoch FROM ended_at - started_at)::float8 AS duration, events, pageviews, entry_path, exit_path,
            country, device, referrer
     FROM sessions WHERE project_id = $1 AND started_at >= ${tsParam(2)} AND started_at < ${tsParam(3)} ${where}
     ORDER BY started_at DESC LIMIT $4`,
    params,
  );
  return rows.map((r) => ({
    sessionId: r.session_id,
    distinctId: r.distinct_id,
    startedAt: r.started,
    durationSeconds: r.duration,
    events: r.events,
    pageviews: r.pageviews,
    entryPath: r.entry_path,
    exitPath: r.exit_path,
    country: r.country,
    device: r.device,
    referrer: r.referrer,
  }));
}

export async function eventNames(q: QueryRunner, projectId: number, from: number, to: number): Promise<{ name: string; count: number }[]> {
  const rows = await q.query<{ name: string; count: number }>(
    'event_names',
    `SELECT event AS name, sum(events)::float8 AS count FROM events_1h
     WHERE project_id = $1 AND bucket >= ${tsParam(2)} AND bucket < ${tsParam(3)}
     GROUP BY 1 ORDER BY 2 DESC LIMIT 500`,
    [projectId, Math.floor(from / 3_600_000) * 3_600_000, to],
  );
  return rows;
}
