import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { Registry } from 'prom-client';
import type { FastifyInstance } from 'fastify';
import { hashPassword, type Pool } from '@driftline/db';
import { resetData, setupTestDatabase, TEST_REDIS_URL } from '@driftline/db/testing';
import type {
  BreakdownResponse,
  Dashboard,
  EventsPage,
  FunnelResponse,
  RetentionResponse,
  TimeseriesResponse,
} from '@driftline/shared';
import { KEYS, type LiveDelta } from '@driftline/shared';
import { buildApiApp } from '../../src/app.js';
import { AccessResolver, SessionSigner } from '../../src/auth.js';
import { loadConfig } from '../../src/config.js';
import { ResponseCache } from '../../src/http.js';
import { LiveHub } from '../../src/live/hub.js';
import { createApiMetrics } from '../../src/metrics.js';
import { QueryRunner } from '../../src/queries/db.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const PASSWORD = 'correct horse battery staple';

let pool: Pool;
let redis: Redis;
let sub: Redis;
let hub: LiveHub;
let app: FastifyInstance;
let p1: number;
let p2: number;
const cookies: Record<'owner' | 'viewer' | 'outsider', string> = { owner: '', viewer: '', outsider: '' };

// Fixed analysis window: three whole hours that ended at least an hour ago.
const T0 = Math.floor((Date.now() - 5 * HOUR) / HOUR) * HOUR;
const RANGE = { from: T0, to: T0 + 3 * HOUR };
// Whole UTC days for retention.
const D0 = Math.floor((Date.now() - 6 * DAY) / DAY) * DAY;

interface Ev {
  at: number;
  event: string;
  user: string;
  path?: string;
  country?: string;
}

// The funnel view_product → add_to_cart → checkout_started → purchase, 60 min window:
//  u1 completes it; u2 drops after add_to_cart; u3 adds to cart *before* viewing
//  (out of order, so only step 1 counts); u4 adds to cart two hours later (outside window).
const EVENTS: Ev[] = [
  { at: T0 + 30_000, event: '$pageview', user: 'u1', path: '/home', country: 'US' },
  { at: T0 + 30_000, event: '$pageview', user: 'u2', path: '/home', country: 'US' },
  { at: T0 + 30_000, event: '$pageview', user: 'u3', path: '/pricing', country: 'DE' },
  { at: T0 + 30_000, event: '$pageview', user: 'u4', path: '/home', country: 'IN' },
  { at: T0 + 1 * MIN, event: 'view_product', user: 'u1' },
  { at: T0 + 3 * MIN, event: 'add_to_cart', user: 'u1' },
  { at: T0 + 5 * MIN, event: 'checkout_started', user: 'u1' },
  { at: T0 + 10 * MIN, event: 'purchase', user: 'u1' },
  { at: T0 + 1 * MIN, event: 'view_product', user: 'u2' },
  { at: T0 + 2 * MIN, event: 'add_to_cart', user: 'u2' },
  { at: T0 + 1 * MIN, event: 'add_to_cart', user: 'u3' },
  { at: T0 + 5 * MIN, event: 'view_product', user: 'u3' },
  { at: T0 + 1 * MIN, event: 'view_product', user: 'u4' },
  { at: T0 + 2 * HOUR + 5 * MIN, event: 'add_to_cart', user: 'u4' },
];

async function insertEvents(projectId: number, events: Ev[]) {
  let i = 0;
  for (const e of events) {
    await pool.query(
      `INSERT INTO events (ts, project_id, message_id, event, distinct_id, session_id, path, country, device, browser, os, received_at)
       VALUES (to_timestamp($1::float8 / 1000), $2, $3, $4, $5, $6, $7, $8, 'Desktop', 'Chrome', 'macOS', now())`,
      [e.at, projectId, `m-${projectId}-${i++}`, e.event, e.user, `s-${e.user}`, e.path ?? null, e.country ?? null],
    );
  }
  // Rows inserted below a continuous aggregate's watermark only show up after a refresh.
  for (const view of ['events_1m', 'pages_1h', 'audience_1h', 'referrers_1h', 'events_1h']) {
    await pool.query(`CALL refresh_continuous_aggregate($1, NULL, now() - interval '1 minute')`, [view]);
  }
}

async function insertSession(projectId: number, user: string, startedAt: number) {
  await pool.query(
    `INSERT INTO sessions (project_id, session_id, distinct_id, started_at, ended_at, events, pageviews)
     VALUES ($1, $2, $3, to_timestamp($4::float8 / 1000), to_timestamp($4::float8 / 1000) + interval '5 minutes', 3, 2)`,
    [projectId, `ret-${user}-${startedAt}`, user, startedAt],
  );
}

async function createUser(email: string): Promise<number> {
  const r = await pool.query<{ id: number }>('INSERT INTO users (email, name, password_hash) VALUES ($1, $1, $2) RETURNING id', [
    email,
    await hashPassword(PASSWORD),
  ]);
  return r.rows[0]!.id;
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  const cookie = res.cookies.find((c) => c.name === 'dl_session');
  expect(cookie?.httpOnly).toBe(true);
  return `dl_session=${cookie!.value}`;
}

function get<T>(url: string, as: keyof typeof cookies | null = 'owner', headers: Record<string, string> = {}) {
  return app
    .inject({ method: 'GET', url, headers: { ...(as ? { cookie: cookies[as] } : {}), ...headers } })
    .then((res) => ({ status: res.statusCode, body: res.json() as T, res }));
}

function send<T>(method: 'POST' | 'PUT' | 'DELETE', url: string, payload: unknown, as: keyof typeof cookies = 'owner') {
  return app
    .inject({ method, url, payload: payload as object, headers: { cookie: cookies[as] } })
    .then((res) => ({ status: res.statusCode, body: res.json() as T }));
}

const qs = (o: Record<string, string | number>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();

beforeAll(async () => {
  pool = await setupTestDatabase();
  redis = new Redis(TEST_REDIS_URL);
  sub = new Redis(TEST_REDIS_URL);
  await redis.flushdb();
  await resetData(pool);

  const owner = await createUser('owner@example.test');
  const viewer = await createUser('viewer@example.test');
  await createUser('outsider@example.test');
  const projects = await pool.query<{ id: number }>(
    `INSERT INTO projects (name, slug) VALUES ('Shop', 'shop-${T0}'), ('Docs', 'docs-${T0}') RETURNING id`,
  );
  [p1, p2] = projects.rows.map((r) => r.id) as [number, number];
  await pool.query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $3, 'owner'), ($2, $3, 'owner'), ($1, $4, 'viewer')`,
    [p1, p2, owner, viewer],
  );
  await insertEvents(p1, EVENTS);
  await insertEvents(p2, [{ at: T0 + MIN, event: '$pageview', user: 'other', path: '/docs' }]);

  // Retention: a, b, c first seen on D0; a returns D1, b returns D2; d first seen D1.
  await insertSession(p1, 'a', D0 + HOUR);
  await insertSession(p1, 'b', D0 + 2 * HOUR);
  await insertSession(p1, 'c', D0 + 3 * HOUR);
  await insertSession(p1, 'a', D0 + DAY + HOUR);
  await insertSession(p1, 'b', D0 + 2 * DAY + HOUR);
  await insertSession(p1, 'd', D0 + DAY + 2 * HOUR);
  await pool.query(
    `INSERT INTO sessions (project_id, session_id, distinct_id, started_at, ended_at, events, pageviews, entry_path, device, browser)
     VALUES ($1, 's-u1', 'u1', to_timestamp($2::float8 / 1000), to_timestamp($3::float8 / 1000), 5, 1, '/home', 'Desktop', 'Chrome')`,
    [p1, T0 + 30_000, T0 + 10 * MIN],
  );

  const registry = new Registry();
  const metrics = createApiMetrics(registry);
  const config = loadConfig();
  const signer = new SessionSigner('integration-test-secret-integration-test-secret', 1);
  hub = new LiveHub(sub, redis, metrics, undefined, 200);
  await hub.start();
  app = await buildApiApp(
    {
      config,
      pool,
      redis,
      q: new QueryRunner(pool, metrics.query),
      access: new AccessResolver(pool, signer),
      signer,
      cache: new ResponseCache(redis, 0, metrics),
      hub,
      system: { snapshot: async () => ({}) as never },
      metrics,
    },
    { logger: false },
  );
  cookies.owner = await login('owner@example.test');
  cookies.viewer = await login('viewer@example.test');
  cookies.outsider = await login('outsider@example.test');
});

afterAll(async () => {
  await app?.close();
  await hub?.stop();
  await sub?.quit();
  await redis?.quit();
  await pool?.end();
});

describe('auth and access control', () => {
  it('rejects bad credentials without revealing which part was wrong', async () => {
    const wrongPw = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'owner@example.test', password: 'nope' } });
    const noUser = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'ghost@example.test', password: 'nope' } });
    expect(wrongPw.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPw.json()).toEqual(noUser.json());
  });

  it('returns the signed-in user with their projects and roles', async () => {
    const me = await get<{ user: { email: string }; projects: { id: number; role: string }[] }>('/api/auth/me', 'viewer');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('viewer@example.test');
    expect(me.body.projects).toEqual([expect.objectContaining({ id: p1, role: 'viewer' })]);
  });

  it('401s without a session, 404s for projects the user is not a member of', async () => {
    expect((await get(`/api/projects/${p1}/overview?${qs(RANGE)}`, null)).status).toBe(401);
    expect((await get(`/api/projects/${p1}/overview?${qs(RANGE)}`, 'outsider')).status).toBe(404);
    expect((await get(`/api/projects/${p2}/overview?${qs(RANGE)}`, 'viewer')).status).toBe(404);
  });

  it('rejects a tampered session cookie', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookies.owner.slice(0, -3) + 'xyz' } });
    expect(res.statusCode).toBe(401);
  });

  it('only accepts JSON for mutations (CSRF guard)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/projects/${p1}/annotations`,
      payload: 'ts=1&kind=note&title=x',
      headers: { cookie: cookies.owner, 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(res.statusCode).toBe(415);
  });

  it('lets viewers read but not write', async () => {
    expect((await get(`/api/projects/${p1}/alerts/rules`, 'viewer')).status).toBe(200);
    const rule = {
      name: 'x',
      metric: { type: 'event_count', event: null },
      windowMinutes: 5,
      condition: { kind: 'threshold', comparator: 'gt', value: 10 },
    };
    expect((await send('POST', `/api/projects/${p1}/alerts/rules`, rule, 'viewer')).status).toBe(403);
    expect((await send('POST', `/api/projects/${p1}/alerts/rules`, rule, 'owner')).status).toBe(201);
  });
});

describe('analytics queries', () => {
  it('validates query parameters', async () => {
    expect((await get(`/api/projects/${p1}/timeseries?from=10&to=5`)).status).toBe(400);
    expect((await get(`/api/projects/${p1}/breakdown?${qs({ ...RANGE, dimension: 'shoe_size' })}`)).status).toBe(400);
  });

  it('time series: hourly event counts from the rollup, with empty buckets filled', async () => {
    const { status, body } = await get<TimeseriesResponse>(`/api/projects/${p1}/timeseries?${qs({ ...RANGE, interval: '1h' })}`);
    expect(status).toBe(200);
    expect(body.source).toBe('events_1h');
    expect(body.timestamps).toEqual([T0, T0 + HOUR, T0 + 2 * HOUR]);
    expect(body.series).toEqual([{ name: 'all', values: [13, 0, 1] }]);
  });

  it('time series: raw path for unique users and filters agrees with the rollup', async () => {
    const users = await get<TimeseriesResponse>(`/api/projects/${p1}/timeseries?${qs({ ...RANGE, interval: '1h', metric: 'users' })}`);
    expect(users.body.source).toBe('raw');
    expect(users.body.series[0]!.values).toEqual([4, 0, 1]);
    const us = await get<TimeseriesResponse>(
      `/api/projects/${p1}/timeseries?${qs({ ...RANGE, interval: '1h', events: '$pageview', filter: 'country:US' })}`,
    );
    expect(us.body.series).toEqual([{ name: '$pageview', values: [2, 0, 0] }]);
  });

  it('time series: per-minute buckets from events_1m', async () => {
    const { body } = await get<TimeseriesResponse>(
      `/api/projects/${p1}/timeseries?${qs({ from: T0, to: T0 + 15 * MIN, interval: '5m', events: 'view_product,add_to_cart' })}`,
    );
    expect(body.source).toBe('events_1m');
    const byName = Object.fromEntries(body.series.map((s) => [s.name, s.values]));
    // u3 viewed at +5m, so lands in the second bucket.
    expect(byName.view_product).toEqual([3, 1, 0]);
    expect(byName.add_to_cart).toEqual([3, 0, 0]);
  });

  it('breakdown by page counts events and distinct users', async () => {
    const { body } = await get<BreakdownResponse>(`/api/projects/${p1}/breakdown?${qs({ ...RANGE, dimension: 'path', event: '$pageview' })}`);
    expect(body.rows).toEqual([
      { key: '/home', events: 3, users: 3 },
      { key: '/pricing', events: 1, users: 1 },
    ]);
    expect(body.totalEvents).toBe(4);
  });

  it('breakdown by event name', async () => {
    const { body } = await get<BreakdownResponse>(`/api/projects/${p1}/breakdown?${qs({ ...RANGE, dimension: 'event' })}`);
    const map = Object.fromEntries(body.rows.map((r) => [r.key, r.events]));
    expect(map).toEqual({ $pageview: 4, view_product: 4, add_to_cart: 4, checkout_started: 1, purchase: 1 });
  });

  it('funnel respects step order and the conversion window', async () => {
    const { status, body } = await send<FunnelResponse>('POST', `/api/projects/${p1}/funnel`, {
      ...RANGE,
      steps: ['view_product', 'add_to_cart', 'checkout_started', 'purchase'],
      windowMinutes: 60,
    });
    expect(status).toBe(200);
    expect(body.steps.map((s) => s.users)).toEqual([4, 2, 1, 1]);
    expect(body.steps[1]!.conversion).toBeCloseTo(0.5);
    expect(body.steps[2]!.stepConversion).toBeCloseTo(0.5);
    // u1 viewed at +1m and added at +3m; u2 at +1m / +2m → median of 120s and 60s.
    expect(body.steps[1]!.medianSecondsFromPrevious).toBeCloseTo(90);
  });

  it('a wider funnel window picks up the late conversion', async () => {
    const { body } = await send<FunnelResponse>('POST', `/api/projects/${p1}/funnel`, {
      ...RANGE,
      steps: ['view_product', 'add_to_cart'],
      windowMinutes: 180,
    });
    expect(body.steps.map((s) => s.users)).toEqual([4, 3]);
  });

  it('retention cohorts by day', async () => {
    const { body } = await get<RetentionResponse>(`/api/projects/${p1}/retention?${qs({ from: D0, to: D0 + 4 * DAY, period: 'day' })}`);
    expect(body.cohorts[0]).toEqual({ start: D0, size: 3, retained: [3, 1, 1, 0] });
    expect(body.cohorts[1]).toEqual({ start: D0 + DAY, size: 1, retained: [1, 0, 0] });
  });

  it('keeps projects isolated', async () => {
    const { body } = await get<BreakdownResponse>(`/api/projects/${p2}/breakdown?${qs({ ...RANGE, dimension: 'path' })}`);
    expect(body.rows).toEqual([{ key: '/docs', events: 1, users: 1 }]);
  });
});

describe('event explorer and export', () => {
  it('paginates with a keyset cursor without gaps or duplicates', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: { body: EventsPage } = await get<EventsPage>(
        `/api/projects/${p1}/events?${qs({ ...RANGE, limit: 4, ...(cursor ? { cursor } : {}) })}`,
      );
      seen.push(...page.body.events.map((e) => `${e.ts}:${e.distinctId}:${e.name}`));
      cursor = page.body.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toHaveLength(EVENTS.length);
    expect(new Set(seen).size).toBe(EVENTS.length);
    expect(pages).toBe(4);
  });

  it('filters by user and returns newest first', async () => {
    const { body } = await get<EventsPage>(`/api/projects/${p1}/events?${qs({ ...RANGE, distinctId: 'u1' })}`);
    expect(body.events.map((e) => e.name)).toEqual(['purchase', 'checkout_started', 'add_to_cart', 'view_product', '$pageview']);
  });

  it('streams a CSV export', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/projects/${p1}/events.csv?${qs({ ...RANGE, event: '$pageview' })}`,
      headers: { cookie: cookies.owner },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.body.trim().split('\n');
    expect(lines[0]).toMatch(/^timestamp,event,distinct_id/);
    expect(lines).toHaveLength(5);
  });

  it('returns a session timeline in order', async () => {
    const { status, body } = await get<{ events: { name: string }[] }>(`/api/projects/${p1}/sessions/s-u1`);
    expect(status).toBe(200);
    expect(body.events.map((e) => e.name)).toEqual(['$pageview', 'view_product', 'add_to_cart', 'checkout_started', 'purchase']);
  });
});

describe('dashboards and share links', () => {
  let dash: Dashboard;

  it('creates, updates and lists dashboards', async () => {
    const created = await send<Dashboard>('POST', `/api/projects/${p1}/dashboards`, {
      name: 'Growth',
      range: '7d',
      widgets: [{ type: 'kpi', id: 'k1', title: 'Events', metric: 'events', event: null, span: 3 }],
    });
    expect(created.status).toBe(201);
    dash = created.body;
    const updated = await send<Dashboard>('PUT', `/api/projects/${p1}/dashboards/${dash.id}`, { ...dash, name: 'Growth v2' });
    expect(updated.body.name).toBe('Growth v2');
    const list = await get<Dashboard[]>(`/api/projects/${p1}/dashboards`);
    expect(list.body.map((d) => d.name)).toContain('Growth v2');
  });

  it('a share token grants read-only analytics on that project only', async () => {
    const shared = await send<Dashboard>('POST', `/api/projects/${p1}/dashboards/${dash.id}/share`, {});
    const token = shared.body.shareToken!;
    expect(token).toMatch(/^[\w-]{20,}$/);

    const open = await get<{ dashboard: Dashboard; project: { id: number } }>(`/api/share/${token}`, null);
    expect(open.status).toBe(200);
    expect(open.body.project.id).toBe(p1);
    expect(open.body.dashboard.shareToken).toBeNull();

    const h = { 'x-share-token': token };
    expect((await get(`/api/projects/${p1}/timeseries?${qs(RANGE)}`, null, h)).status).toBe(200);
    expect((await get(`/api/projects/${p1}/events?${qs(RANGE)}`, null, h)).status).toBe(401);
    expect((await get(`/api/projects/${p2}/timeseries?${qs(RANGE)}`, null, h)).status).toBe(404);

    // Revoking kills the link immediately.
    await send('DELETE', `/api/projects/${p1}/dashboards/${dash.id}/share`, undefined);
    expect((await get(`/api/share/${token}`, null)).status).toBe(404);
    expect((await get(`/api/projects/${p1}/timeseries?${qs(RANGE)}`, null, h)).status).toBe(404);
  });
});

describe('server-sent events', () => {
  it('streams a snapshot immediately, then live updates fanned out from Redis pub/sub', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const ctrl = new AbortController();
    const res = await fetch(`${address}/api/projects/${p1}/stream`, { headers: { cookie: cookies.owner }, signal: ctrl.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (pattern: RegExp) => {
      const deadline = Date.now() + 5000;
      while (!pattern.test(text) && Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return pattern.test(text);
    };
    expect(await readUntil(/event: snapshot/)).toBe(true);

    // What the processor publishes after committing a batch.
    const second = Math.floor(Date.now() / 1000);
    await redis.incrby(KEYS.liveSecond(p1, second), 7);
    const delta: LiveDelta = {
      projectId: p1,
      inserted: 7,
      byName: { purchase: 7 },
      at: Date.now(),
      sample: [
        { messageId: 'm9', ts: Date.now(), name: 'purchase', distinctId: 'u9', sessionId: 's9', path: '/checkout', referrer: null, country: 'US', device: 'Desktop', browser: 'Chrome' },
      ],
    };
    await redis.publish(KEYS.liveChannel(p1), JSON.stringify(delta));
    expect(await readUntil(/event: tail[\s\S]*"purchase"/)).toBe(true);
    ctrl.abort();
  });
});
