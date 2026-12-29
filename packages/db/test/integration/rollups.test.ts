import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestProject, setupTestDatabase } from '../../src/testing.js';
import type { Pool } from '../../src/pool.js';

let pool: Pool;
let projectId: number;
// A fixed historical day keeps buckets deterministic and away from "now".
const DAY = Date.UTC(2026, 2, 14);

interface Row {
  minute: number;
  event: string;
  n: number;
}

async function insert(rows: { ts: number; event: string; id: string }[]): Promise<void> {
  await pool.query(
    `INSERT INTO events (ts, project_id, message_id, event, distinct_id, device, browser, os, received_at, path, referrer, country)
     SELECT to_timestamp(t.ts / 1000.0), $1, t.id, t.event, 'u-' || (t.ts % 7), 'desktop', 'Chrome', 'macOS', now(),
            '/p' || (t.ts % 3), CASE WHEN t.ts % 2 = 0 THEN 'google.com' END, 'US'
     FROM unnest($2::int8[], $3::text[], $4::text[]) AS t(ts, event, id)`,
    [projectId, rows.map((r) => r.ts), rows.map((r) => r.event), rows.map((r) => r.id)],
  );
}

async function refresh(view: string): Promise<void> {
  // refresh_continuous_aggregate can't run inside a transaction block; pool.query is autocommit.
  await pool.query(`CALL refresh_continuous_aggregate($1, $2::timestamptz, $3::timestamptz)`, [
    view,
    new Date(DAY - 86_400_000).toISOString(),
    new Date(DAY + 2 * 86_400_000).toISOString(),
  ]);
}

beforeAll(async () => {
  pool = await setupTestDatabase();
  projectId = await createTestProject(pool);
  // Deterministic pseudo-random spread of 5,000 events over 6 hours and 4 event names.
  let x = 12345;
  const rand = () => (x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const names = ['$pageview', 'signup', 'add_to_cart', 'purchase'];
  const rows = Array.from({ length: 5000 }, (_, i) => ({
    ts: DAY + Math.floor(rand() * 6 * 3_600_000),
    event: names[Math.floor(rand() * names.length)]!,
    id: `m-${i}`,
  }));
  await insert(rows);
});

afterAll(async () => {
  await pool.end();
});

describe('continuous aggregates', () => {
  it('events_1m matches a GROUP BY over raw rows exactly', async () => {
    await refresh('events_1m');
    const raw = await pool.query<Row>(
      `SELECT extract(epoch FROM time_bucket('1 minute', ts))::bigint * 1000 AS minute, event, count(*)::int AS n
       FROM events WHERE project_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
      [projectId],
    );
    const agg = await pool.query<Row>(
      `SELECT extract(epoch FROM bucket)::bigint * 1000 AS minute, event, events::int AS n
       FROM events_1m WHERE project_id = $1 ORDER BY 1, 2`,
      [projectId],
    );
    expect(agg.rows.length).toBeGreaterThan(300);
    expect(agg.rows).toEqual(raw.rows);
  });

  it('the hierarchical events_1h equals the hourly sum of events_1m', async () => {
    await refresh('events_1h');
    const fromMinutes = await pool.query(
      `SELECT time_bucket('1 hour', bucket) AS hour, event, sum(events)::int AS n
       FROM events_1m WHERE project_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
      [projectId],
    );
    const hourly = await pool.query(
      `SELECT bucket AS hour, event, events::int AS n FROM events_1h WHERE project_id = $1 ORDER BY 1, 2`,
      [projectId],
    );
    expect(hourly.rows).toHaveLength(6 * 4);
    expect(hourly.rows).toEqual(fromMinutes.rows);
    const total = hourly.rows.reduce((s, r) => s + Number(r.n), 0);
    expect(total).toBe(5000);
  });

  it('dimension rollups reconcile with raw counts', async () => {
    await refresh('pages_1h');
    await refresh('referrers_1h');
    const pages = await pool.query(`SELECT path, sum(events)::int AS n FROM pages_1h WHERE project_id = $1 GROUP BY 1 ORDER BY 1`, [projectId]);
    const rawPages = await pool.query(`SELECT path, count(*)::int AS n FROM events WHERE project_id = $1 GROUP BY 1 ORDER BY 1`, [projectId]);
    expect(pages.rows).toEqual(rawPages.rows);
    const refs = await pool.query(
      `SELECT coalesce(referrer, '(direct)') AS r, sum(events)::int AS n FROM referrers_1h WHERE project_id = $1 GROUP BY 1 ORDER BY 1`,
      [projectId],
    );
    expect(refs.rows.reduce((s, r) => s + Number(r.n), 0)).toBe(5000);
  });

  it('late data is picked up by the next refresh (invalidation), and real-time aggregation shows it before that', async () => {
    const minute = DAY + 30 * 60_000;
    const before = await pool.query(
      `SELECT coalesce(sum(events), 0)::int AS n FROM events_1m WHERE project_id = $1 AND bucket = to_timestamp($2 / 1000.0)`,
      [projectId, minute],
    );
    await insert(Array.from({ length: 25 }, (_, i) => ({ ts: minute + i * 1000, event: 'late_event', id: `late-${i}` })));
    await refresh('events_1m');
    const after = await pool.query(
      `SELECT coalesce(sum(events), 0)::int AS n FROM events_1m WHERE project_id = $1 AND bucket = to_timestamp($2 / 1000.0)`,
      [projectId, minute],
    );
    expect(after.rows[0].n - before.rows[0].n).toBe(25);

    // Real-time aggregation: rows in the last minute appear without any refresh.
    const now = Date.now();
    await insert([{ ts: now, event: 'realtime_probe', id: `rt-${now}` }]);
    const rt = await pool.query(
      `SELECT sum(events)::int AS n FROM events_1m WHERE project_id = $1 AND event = 'realtime_probe'`,
      [projectId],
    );
    expect(rt.rows[0].n).toBe(1);
  });

  it('installs retention and compression policies', async () => {
    const jobs = await pool.query<{ proc_name: string; hypertable_name: string }>(
      `SELECT proc_name, hypertable_name FROM timescaledb_information.jobs WHERE proc_schema = '_timescaledb_functions'`,
    );
    const procs = jobs.rows.map((j) => j.proc_name);
    expect(procs).toContain('policy_compression');
    expect(procs).toContain('policy_retention');
    expect(procs.filter((p) => p === 'policy_refresh_continuous_aggregate').length).toBe(5);
  });
});
