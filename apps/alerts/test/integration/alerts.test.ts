import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import type { Pool } from '@driftline/db';
import { createTestProject, resetData, setupTestDatabase, TEST_REDIS_URL } from '@driftline/db/testing';
import { KEYS, type AlertRuleInput } from '@driftline/shared';
import { RuleEvaluator } from '../../src/evaluator.js';
import { LeaderLease } from '../../src/leader.js';
import { WebhookDispatcher } from '../../src/webhooks.js';

let pool: Pool;
let redis: Redis;
let sub: Redis;
let projectId: number;
let server: Server;
let received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
let respondWith = 200;
let hookUrl = '';

const NOW = Math.floor(Date.now() / 60_000) * 60_000 + 15_000; // 15 s into the current minute
const LAST_MINUTE = NOW - 15_000 - 60_000; // start of the last complete minute

async function insertEvents(event: string, count: number, at = LAST_MINUTE + 10_000): Promise<void> {
  await pool.query(
    `INSERT INTO events (ts, project_id, message_id, event, distinct_id, device, browser, os, received_at)
     SELECT to_timestamp(($3::int8 + g) / 1000.0), $1, $2 || '-' || g || '-' || $3::int8, $2, 'u' || g, 'desktop', 'Chrome', 'macOS', now()
     FROM generate_series(1, $4) g`,
    [projectId, event, at, count],
  );
}

async function createRule(input: AlertRuleInput): Promise<number> {
  const r = await pool.query<{ id: number }>(
    `INSERT INTO alert_rules (project_id, name, metric, window_minutes, condition, cooldown_minutes, webhook_url)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [projectId, input.name, input.metric, input.windowMinutes, input.condition, input.cooldownMinutes ?? 10, input.webhookUrl ?? null],
  );
  return r.rows[0]!.id;
}

const evaluator = (now: number) => new RuleEvaluator(pool, redis, { concurrency: 2, now: () => now });

beforeAll(async () => {
  pool = await setupTestDatabase();
  redis = new Redis(TEST_REDIS_URL);
  sub = new Redis(TEST_REDIS_URL);
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = respondWith;
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  hookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await Promise.all([redis.quit(), sub.quit(), pool.end()]);
});

beforeEach(async () => {
  await resetData(pool);
  projectId = await createTestProject(pool);
  received = [];
  respondWith = 200;
});

describe('RuleEvaluator', () => {
  it('fires a threshold rule once, notifies in-app and via pub/sub, queues the webhook, then resolves', async () => {
    const ruleId = await createRule({
      name: 'Checkout errors',
      metric: { type: 'event_count', event: 'checkout_error' },
      windowMinutes: 1,
      condition: { kind: 'threshold', comparator: 'gt', value: 5 },
      webhookUrl: hookUrl,
    });
    await insertEvents('checkout_error', 12);

    const messages: string[] = [];
    sub.on('message', (_c, m) => messages.push(m));
    await sub.subscribe(KEYS.notifyChannel(projectId));

    const r1 = await evaluator(NOW).runCycle();
    expect(r1).toMatchObject({ evaluated: 1, fired: 1, errors: 0 });
    const rule = (await pool.query('SELECT state, last_value FROM alert_rules WHERE id = $1', [ruleId])).rows[0];
    expect(rule).toEqual({ state: 'firing', last_value: 12 });

    const events = (await pool.query('SELECT state, value, message FROM alert_events WHERE rule_id = $1', [ruleId])).rows;
    expect(events).toHaveLength(1);
    expect(events[0].message).toBe('Checkout errors: 12 events of "checkout_error" in 1m (threshold > 5)');
    const notes = (await pool.query('SELECT title, severity FROM notifications WHERE project_id = $1', [projectId])).rows;
    expect(notes).toEqual([{ title: 'Alert: Checkout errors', severity: 'critical' }]);
    expect((await pool.query('SELECT count(*)::int AS n FROM webhook_deliveries')).rows[0].n).toBe(1);

    await new Promise((r) => setTimeout(r, 50));
    expect(messages).toHaveLength(1);
    expect(JSON.parse(messages[0]!)).toMatchObject({ title: 'Alert: Checkout errors', severity: 'critical' });

    // Still breached: no duplicate alert.
    const r2 = await evaluator(NOW + 5_000).runCycle();
    expect(r2.fired).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM alert_events')).rows[0].n).toBe(1);

    // Two minutes later the window is empty: resolves.
    const r3 = await evaluator(NOW + 120_000).runCycle();
    expect(r3.resolved).toBe(1);
    const states = (await pool.query('SELECT state FROM alert_events WHERE rule_id = $1 ORDER BY id', [ruleId])).rows.map((x) => x.state);
    expect(states).toEqual(['firing', 'ok']);
  });

  it('respects the cooldown between repeated firings', async () => {
    await createRule({
      name: 'Low purchases',
      metric: { type: 'event_count', event: 'purchase' },
      windowMinutes: 1,
      condition: { kind: 'threshold', comparator: 'lt', value: 1 },
      cooldownMinutes: 30,
    });
    expect((await evaluator(NOW).runCycle()).fired).toBe(1);
    await insertEvents('purchase', 3, NOW + 5_000); // lands in the minute that is complete at NOW + 60 s
    expect((await evaluator(NOW + 60_000).runCycle()).resolved).toBe(1);
    // Breached again 2 minutes later, but within the 30-minute cooldown.
    const r = await evaluator(NOW + 180_000).runCycle();
    expect(r).toMatchObject({ fired: 0, suppressed: 1 });
  });

  it('fires a z-score anomaly on a spike against a steady baseline', async () => {
    await createRule({
      name: 'Traffic anomaly',
      metric: { type: 'event_count', event: '$pageview' },
      windowMinutes: 1,
      condition: { kind: 'anomaly', zThreshold: 3, baselineWindows: 10, direction: 'up', minCount: 5 },
    });
    for (let i = 1; i <= 10; i++) await insertEvents('$pageview', 20 + (i % 3), LAST_MINUTE - i * 60_000 + 1_000);
    await insertEvents('$pageview', 90);
    // Baseline minutes may sit below the aggregate's watermark, where real-time
    // aggregation doesn't look; refresh so they are materialized (in production
    // the 30-second policy does this).
    await pool.query(`CALL refresh_continuous_aggregate('events_1m', now() - interval '1 hour', now() - interval '1 minute')`);
    const r = await evaluator(NOW).runCycle();
    expect(r.fired).toBe(1);
    const ev = (await pool.query('SELECT score, message FROM alert_events')).rows[0];
    expect(ev.score).toBeGreaterThan(3);
    expect(ev.score).toBeLessThan(99); // a real baseline, not an all-zero one
    expect(ev.message).toMatch(/^Traffic anomaly: 90 events .* z = /);
  });

  it('counts unique users from raw events', async () => {
    await createRule({
      name: 'Active users',
      metric: { type: 'unique_users', event: null },
      windowMinutes: 1,
      condition: { kind: 'threshold', comparator: 'gte', value: 7 },
    });
    await insertEvents('x', 7);
    await insertEvents('y', 7); // same 7 users (u1..u7)
    await evaluator(NOW).runCycle();
    expect((await pool.query('SELECT last_value FROM alert_rules')).rows[0].last_value).toBe(7);
  });
});

describe('WebhookDispatcher', () => {
  async function queueDelivery(maxAttempts = 3): Promise<number> {
    const ruleId = await createRule({
      name: 'r',
      metric: { type: 'event_count', event: null },
      windowMinutes: 1,
      condition: { kind: 'threshold', comparator: 'gt', value: 0 },
    });
    const ev = await pool.query<{ id: number }>(
      `INSERT INTO alert_events (rule_id, project_id, state, value, message) VALUES ($1, $2, 'firing', 1, 'm') RETURNING id`,
      [ruleId, projectId],
    );
    const d = await pool.query<{ id: number }>(
      'INSERT INTO webhook_deliveries (alert_event_id, url, payload, max_attempts) VALUES ($1, $2, $3, $4) RETURNING id',
      [ev.rows[0]!.id, hookUrl, { hello: 'world' }, maxAttempts],
    );
    return d.rows[0]!.id;
  }

  const dispatcher = () => new WebhookDispatcher(pool, { secret: 'whsec', timeoutMs: 2000, allowPrivate: true });

  it('delivers with a verifiable HMAC signature', async () => {
    const id = await queueDelivery();
    expect(await dispatcher().runOnce()).toBe(1);
    expect(received).toHaveLength(1);
    const sig = String(received[0]!.headers['x-driftline-signature']);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(sig)!;
    expect(createHmac('sha256', 'whsec').update(`${t}.${received[0]!.body}`).digest('hex')).toBe(v1);
    const row = (await pool.query('SELECT status, attempts, last_status FROM webhook_deliveries WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ status: 'delivered', attempts: 1, last_status: 200 });
  });

  it('retries with backoff and gives up after max attempts', async () => {
    respondWith = 500;
    const id = await queueDelivery(2);
    await dispatcher().runOnce();
    let row = (await pool.query('SELECT status, attempts, last_error, next_attempt_at > now() AS later FROM webhook_deliveries WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ status: 'pending', attempts: 1, last_error: 'HTTP 500', later: true });
    // Not due yet: nothing claimed.
    expect(await dispatcher().runOnce()).toBe(0);
    await pool.query('UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1', [id]);
    await dispatcher().runOnce();
    row = (await pool.query('SELECT status, attempts FROM webhook_deliveries WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ status: 'failed', attempts: 2 });
  });

  it('refuses private targets when the SSRF guard is on', async () => {
    const id = await queueDelivery(1);
    await new WebhookDispatcher(pool, { secret: 's', timeoutMs: 1000, allowPrivate: false }).runOnce();
    expect(received).toHaveLength(0);
    const row = (await pool.query('SELECT status, last_error FROM webhook_deliveries WHERE id = $1', [id])).rows[0];
    expect(row).toEqual({ status: 'failed', last_error: 'webhook target resolves to a private address' });
  });

  it('two dispatchers never claim the same delivery', async () => {
    for (let i = 0; i < 6; i++) await queueDelivery();
    const [a, b] = await Promise.all([dispatcher().claim(4), dispatcher().claim(4)]);
    const ids = [...a, ...b].map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(6);
  });
});

describe('LeaderLease', () => {
  it('elects one leader and fails over when released', async () => {
    const key = `test:leader:${Date.now()}`;
    const a = new LeaderLease(redis, key, 'a', 2000);
    const b = new LeaderLease(redis, key, 'b', 2000);
    expect(await a.refresh()).toBe(true);
    expect(await b.refresh()).toBe(false);
    expect(await a.refresh()).toBe(true); // renew
    await a.release();
    expect(await b.refresh()).toBe(true);
    expect(await a.refresh()).toBe(false);
    await b.release();
  });
});
