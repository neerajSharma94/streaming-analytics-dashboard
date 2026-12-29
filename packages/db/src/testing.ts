import pg from 'pg';
import { createPool, type Pool } from './pool.js';
import { migrate } from './migrate.js';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://driftline:driftline@localhost:5436/driftline_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6382/1';

/** Create the test database if needed and bring it to the latest schema. */
export async function setupTestDatabase(): Promise<Pool> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString() });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${dbName.replace(/"/g, '')}"`);
  } catch (err) {
    // Two suites racing to create it is fine.
    if (!String((err as Error).message).includes('already exists')) throw err;
  } finally {
    await admin.end();
  }
  const pool = createPool({ connectionString: TEST_DATABASE_URL, max: 5, applicationName: 'driftline-test' });
  await migrate(pool);
  return pool;
}

/** Wipe all data (but keep schema and policies). */
export async function resetData(pool: Pool): Promise<void> {
  await pool.query(`TRUNCATE events, sessions, webhook_deliveries, notifications, alert_events, alert_rules,
    annotations, dashboards, api_keys, project_members, projects, users CASCADE`);
  // No RESTART IDENTITY on purpose: continuous-aggregate materializations survive a
  // TRUNCATE, so project ids must stay unique across runs to keep suites independent.
}

/** Insert a bare project and return its id. */
export async function createTestProject(pool: Pool, slug = `p-${Math.random().toString(36).slice(2, 8)}`): Promise<number> {
  const r = await pool.query<{ id: number }>('INSERT INTO projects (name, slug) VALUES ($1, $1) RETURNING id', [slug]);
  return r.rows[0]!.id;
}
