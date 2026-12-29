import type { Pool, PoolClient } from '@driftline/db';
import { PAGEVIEW_EVENT, type EnrichedEvent } from '@driftline/shared';

export interface InsertedRow {
  projectId: number;
  messageId: string;
  name: string;
  distinctId: string;
  sessionId: string | null;
  ts: number;
  path: string | null;
  referrer: string | null;
  country: string | null;
  device: string;
  browser: string;
}

const INSERT_EVENTS = `
INSERT INTO events (ts, project_id, message_id, event, distinct_id, session_id, path, referrer,
                    country, device, browser, os, properties, received_at)
SELECT to_timestamp(t.ts / 1000.0), t.project_id, t.message_id, t.event, t.distinct_id, t.session_id, t.path,
       t.referrer, t.country, t.device, t.browser, t.os, t.properties, to_timestamp(t.received_at / 1000.0)
FROM unnest($1::float8[], $2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[],
            $9::text[], $10::text[], $11::text[], $12::text[], $13::jsonb[], $14::float8[])
     AS t(ts, project_id, message_id, event, distinct_id, session_id, path, referrer, country, device, browser, os,
          properties, received_at)
ON CONFLICT (project_id, message_id, ts) DO NOTHING
RETURNING project_id, message_id`;

const UPSERT_SESSIONS = `
INSERT INTO sessions AS s (project_id, session_id, distinct_id, started_at, ended_at, events, pageviews,
                           entry_path, exit_path, referrer, country, device, browser)
SELECT t.project_id, t.session_id, t.distinct_id, to_timestamp(t.started / 1000.0), to_timestamp(t.ended / 1000.0),
       t.events, t.pageviews, t.entry_path, t.exit_path, t.referrer, t.country, t.device, t.browser
FROM unnest($1::int[], $2::text[], $3::text[], $4::float8[], $5::float8[], $6::int[], $7::int[], $8::text[],
            $9::text[], $10::text[], $11::text[], $12::text[], $13::text[])
     AS t(project_id, session_id, distinct_id, started, ended, events, pageviews, entry_path, exit_path, referrer,
          country, device, browser)
ON CONFLICT (project_id, session_id) DO UPDATE SET
  started_at = LEAST(s.started_at, EXCLUDED.started_at),
  ended_at   = GREATEST(s.ended_at, EXCLUDED.ended_at),
  events     = s.events + EXCLUDED.events,
  pageviews  = s.pageviews + EXCLUDED.pageviews,
  entry_path = CASE WHEN EXCLUDED.started_at < s.started_at AND EXCLUDED.entry_path IS NOT NULL
                    THEN EXCLUDED.entry_path ELSE COALESCE(s.entry_path, EXCLUDED.entry_path) END,
  exit_path  = CASE WHEN EXCLUDED.ended_at >= s.ended_at AND EXCLUDED.exit_path IS NOT NULL
                    THEN EXCLUDED.exit_path ELSE COALESCE(s.exit_path, EXCLUDED.exit_path) END,
  referrer   = CASE WHEN EXCLUDED.started_at < s.started_at THEN COALESCE(EXCLUDED.referrer, s.referrer)
                    ELSE COALESCE(s.referrer, EXCLUDED.referrer) END`;

interface SessionAgg {
  projectId: number;
  sessionId: string;
  distinctId: string;
  started: number;
  ended: number;
  events: number;
  pageviews: number;
  entryPath: string | null;
  entryTs: number;
  exitPath: string | null;
  exitTs: number;
  referrer: string | null;
  country: string | null;
  device: string;
  browser: string;
}

/** Fold newly inserted events into one row per session (a statement can't update the same row twice). */
export function aggregateSessions(events: readonly EnrichedEvent[]): SessionAgg[] {
  const map = new Map<string, SessionAgg>();
  for (const e of events) {
    if (!e.sessionId) continue;
    const k = `${e.projectId}\u0000${e.sessionId}`;
    const isPage = e.name === PAGEVIEW_EVENT;
    let s = map.get(k);
    if (!s) {
      s = {
        projectId: e.projectId,
        sessionId: e.sessionId,
        distinctId: e.distinctId,
        started: e.ts,
        ended: e.ts,
        events: 0,
        pageviews: 0,
        entryPath: null,
        entryTs: Infinity,
        exitPath: null,
        exitTs: -Infinity,
        referrer: e.referrer,
        country: e.country,
        device: e.device,
        browser: e.browser,
      };
      map.set(k, s);
    }
    s.events++;
    if (e.ts < s.started) {
      s.started = e.ts;
      s.referrer = e.referrer ?? s.referrer;
    }
    s.ended = Math.max(s.ended, e.ts);
    if (isPage) {
      s.pageviews++;
      if (e.ts < s.entryTs) {
        s.entryTs = e.ts;
        s.entryPath = e.path;
      }
      if (e.ts >= s.exitTs) {
        s.exitTs = e.ts;
        s.exitPath = e.path;
      }
    }
  }
  return [...map.values()];
}

/**
 * Writes a batch idempotently: raw rows with ON CONFLICT DO NOTHING on the
 * (project_id, message_id, ts) key, then the sessions rollup driven only by the
 * rows that were actually inserted. Both happen in one transaction, so a crash
 * either loses nothing or commits both; redelivery inserts zero rows and the
 * rollup stays exact.
 */
export class EventWriter {
  constructor(private pool: Pool) {}

  async write(events: readonly EnrichedEvent[]): Promise<EnrichedEvent[]> {
    if (events.length === 0) return [];
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await this.insert(client, events);
      await this.upsertSessions(client, inserted);
      await client.query('COMMIT');
      return inserted;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async insert(client: PoolClient, events: readonly EnrichedEvent[]): Promise<EnrichedEvent[]> {
    const cols: unknown[][] = Array.from({ length: 14 }, () => []);
    for (const e of events) {
      cols[0]!.push(e.ts);
      cols[1]!.push(e.projectId);
      cols[2]!.push(e.messageId);
      cols[3]!.push(e.name);
      cols[4]!.push(e.distinctId);
      cols[5]!.push(e.sessionId);
      cols[6]!.push(e.path);
      cols[7]!.push(e.referrer);
      cols[8]!.push(e.country);
      cols[9]!.push(e.device);
      cols[10]!.push(e.browser);
      cols[11]!.push(e.os);
      cols[12]!.push(JSON.stringify(e.properties));
      cols[13]!.push(e.receivedAt);
    }
    const r = await client.query<{ project_id: number; message_id: string }>(INSERT_EVENTS, cols);
    const remaining = new Map<string, number>();
    for (const row of r.rows) {
      const k = `${row.project_id}\u0000${row.message_id}`;
      remaining.set(k, (remaining.get(k) ?? 0) + 1);
    }
    // Map RETURNING rows back to the full events; a message id repeated inside one batch counts once.
    const out: EnrichedEvent[] = [];
    for (const e of events) {
      const k = `${e.projectId}\u0000${e.messageId}`;
      const n = remaining.get(k) ?? 0;
      if (n > 0) {
        out.push(e);
        remaining.set(k, n - 1);
      }
    }
    return out;
  }

  private async upsertSessions(client: PoolClient, inserted: readonly EnrichedEvent[]): Promise<void> {
    const sessions = aggregateSessions(inserted);
    if (sessions.length === 0) return;
    await client.query(UPSERT_SESSIONS, [
      sessions.map((s) => s.projectId),
      sessions.map((s) => s.sessionId),
      sessions.map((s) => s.distinctId),
      sessions.map((s) => s.started),
      sessions.map((s) => s.ended),
      sessions.map((s) => s.events),
      sessions.map((s) => s.pageviews),
      sessions.map((s) => s.entryPath),
      sessions.map((s) => s.exitPath),
      sessions.map((s) => s.referrer),
      sessions.map((s) => s.country),
      sessions.map((s) => s.device),
      sessions.map((s) => s.browser),
    ]);
  }
}

/** Postgres SQLSTATE classes 22 (data exception) and 23 (integrity) mean "this row is bad", not "the DB is down". */
export function isDataError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return typeof code === 'string' && (code.startsWith('22') || code.startsWith('23'));
}
