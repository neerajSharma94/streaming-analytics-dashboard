import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { createTestProject, resetData, setupTestDatabase, TEST_REDIS_URL } from '@driftline/db/testing';
import type { Pool } from '@driftline/db';
import { encodeStreamEntry, type EnrichedEvent } from '@driftline/shared';
import { StreamConsumer } from '../../src/consumer.js';
import { EventWriter } from '../../src/writer.js';

let pool: Pool;
let redis: Redis;
let blocking: Redis;
let projectId: number;
let seq = 0;
const suffix = `${process.pid}-${Date.now()}`;
const stream = `test:events:${suffix}`;
const dlq = `test:dlq:${suffix}`;
const group = 'test-processors';

function event(overrides: Partial<EnrichedEvent> = {}): EnrichedEvent {
  seq++;
  const now = Date.now();
  return {
    projectId,
    messageId: `msg-${suffix}-${seq}`,
    name: '$pageview',
    type: 'page',
    distinctId: `user-${seq % 3}`,
    sessionId: 'sess-1',
    ts: now - 1000 + seq,
    receivedAt: now,
    path: `/page-${seq}`,
    referrer: null,
    country: 'US',
    device: 'desktop',
    browser: 'Chrome',
    os: 'macOS',
    properties: {},
    ...overrides,
  };
}

function consumer(name: string, overrides: Partial<ConstructorParameters<typeof StreamConsumer>[0]> = {}) {
  return new StreamConsumer({
    blocking,
    redis,
    writer: new EventWriter(pool),
    stream,
    dlq,
    group,
    config: {
      consumerName: name,
      batchSize: 100,
      blockMs: 50,
      claimIdleMs: 100,
      claimIntervalMs: 0,
      maxDeliveries: 3,
      dlqMaxLen: 1000,
      trimIntervalMs: 0,
    },
    ...overrides,
  });
}

async function add(...events: EnrichedEvent[]): Promise<string[]> {
  const ids: string[] = [];
  for (const e of events) ids.push((await redis.xadd(stream, '*', ...encodeStreamEntry(e))) as string);
  return ids;
}

async function rowCount(): Promise<number> {
  const r = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM events WHERE project_id = $1', [projectId]);
  return r.rows[0]!.n;
}

async function pendingCount(): Promise<number> {
  const summary = (await redis.xpending(stream, group)) as [number, ...unknown[]];
  return Number(summary[0]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  pool = await setupTestDatabase();
  redis = new Redis(TEST_REDIS_URL);
  blocking = new Redis(TEST_REDIS_URL);
});

afterAll(async () => {
  await redis.del(stream, dlq);
  await Promise.all([redis.quit(), blocking.quit(), pool.end()]);
});

beforeEach(async () => {
  await resetData(pool);
  projectId = await createTestProject(pool);
  await redis.del(stream, dlq);
});

describe('StreamConsumer (real Redis + TimescaleDB)', () => {
  it('writes a batch, acks it and maintains the sessions rollup', async () => {
    const c = consumer('c1');
    await c.ensureGroup();
    await add(event(), event({ name: 'signup', type: 'track', path: null }), event());
    const r = await c.tick();
    expect(r).toMatchObject({ inserted: 3, duplicates: 0, deadLettered: 0, acked: 3 });
    expect(await rowCount()).toBe(3);
    expect(await pendingCount()).toBe(0);
    const s = await pool.query('SELECT events, pageviews, entry_path, exit_path FROM sessions WHERE project_id = $1', [projectId]);
    expect(s.rows[0]).toMatchObject({ events: 3, pageviews: 2 });
    expect(s.rows[0].entry_path).toMatch(/^\/page-/);
  });

  it('is idempotent: redelivering the same messages inserts nothing and leaves rollups exact', async () => {
    const c = consumer('c1');
    await c.ensureGroup();
    const batch = [event(), event(), event()];
    await add(...batch);
    await c.tick();
    // The same three messages appended again (e.g. a client retry, or a
    // crash after commit but before XACK) must not create rows or inflate sessions.
    await add(...batch);
    const r = await c.tick();
    expect(r).toMatchObject({ inserted: 0, duplicates: 3, acked: 3 });
    expect(await rowCount()).toBe(3);
    const s = await pool.query('SELECT events, pageviews FROM sessions WHERE project_id = $1', [projectId]);
    expect(s.rows[0]).toMatchObject({ events: 3, pageviews: 3 });
  });

  it('dedupes a message id repeated inside a single batch', async () => {
    const c = consumer('c1');
    await c.ensureGroup();
    const e = event();
    await add(e, e, e);
    const r = await c.tick();
    expect(r).toMatchObject({ inserted: 1, duplicates: 2 });
    expect(await rowCount()).toBe(1);
  });

  it('reclaims entries from a consumer that crashed before acking', async () => {
    const crashed = consumer('crashed');
    const survivor = consumer('survivor');
    await crashed.ensureGroup();
    await add(event(), event());

    // "crashed" reads the entries (they become pending under its name) and dies.
    const delivered = await crashed.readNew();
    expect(delivered).toHaveLength(2);
    expect(await pendingCount()).toBe(2);
    expect(await rowCount()).toBe(0);

    // Not idle long enough yet: nothing to claim.
    const early = await consumer('survivor', { config: { ...survivorConfig(), claimIdleMs: 60_000 } }).reclaim();
    expect(early.acked).toBe(0);

    await sleep(150);
    const r = await survivor.reclaim();
    expect(r).toMatchObject({ inserted: 2, acked: 2 });
    expect(await rowCount()).toBe(2);
    expect(await pendingCount()).toBe(0);
  });

  it('dead-letters poison messages immediately and acks them', async () => {
    const c = consumer('c1');
    await c.ensureGroup();
    await add(event());
    await redis.xadd(stream, '*', 'e', '{not json');
    await redis.xadd(stream, '*', 'e', JSON.stringify({ ...event(), device: 'toaster' }));
    const r = await c.tick();
    expect(r).toMatchObject({ inserted: 1, deadLettered: 2, acked: 3 });
    const dead = (await redis.xrange(dlq, '-', '+')) as [string, string[]][];
    expect(dead).toHaveLength(2);
    const fields = (i: number) => Object.fromEntries(chunk(dead[i]![1]));
    expect(fields(0).error).toBe('payload is not valid JSON');
    expect(fields(1).error).toMatch(/^schema: device/);
    expect(fields(0).sourceId).toMatch(/^\d+-\d+$/);
    expect(await pendingCount()).toBe(0);
  });

  it('isolates a row the database rejects so the rest of the batch still lands', async () => {
    const c = consumer('c1');
    await c.ensureGroup();
    // jsonb can't store \u0000; Postgres raises a data exception (SQLSTATE 22P05).
    await add(event(), event({ properties: { note: 'bad\u0000byte' } }), event());
    const r = await c.tick();
    expect(r).toMatchObject({ inserted: 2, deadLettered: 1, acked: 3 });
    expect(await rowCount()).toBe(2);
    const dead = (await redis.xrange(dlq, '-', '+')) as [string, string[]][];
    expect(Object.fromEntries(chunk(dead[0]![1])).error).toMatch(/^db: /);
  });

  it('retries infrastructure failures and dead-letters after maxDeliveries', async () => {
    const failing = consumer('flaky', {
      writer: {
        write: async () => {
          throw Object.assign(new Error('connection terminated'), { code: '08006' });
        },
      },
    });
    await failing.ensureGroup();
    await add(event());
    await expect(failing.tick()).rejects.toThrow('connection terminated');
    expect(await pendingCount()).toBe(1); // not acked: will be retried

    // deliveries 2 and 3 still fail and stay pending
    for (let i = 0; i < 2; i++) {
      await sleep(120);
      await expect(failing.reclaim()).rejects.toThrow('connection terminated');
    }
    // 4th delivery > maxDeliveries (3): moved to the DLQ instead of retried
    await sleep(120);
    const r = await failing.reclaim();
    expect(r).toMatchObject({ deadLettered: 1, acked: 1 });
    expect(await pendingCount()).toBe(0);
    const dead = (await redis.xrange(dlq, '-', '+')) as [string, string[]][];
    const f = Object.fromEntries(chunk(dead[0]![1]));
    expect(f.error).toBe('exceeded 3 deliveries');
    expect(Number(f.deliveries)).toBe(4);
  });

  it('a recovered database drains the backlog through reclaim', async () => {
    let healthy = false;
    const real = new EventWriter(pool);
    const c = consumer('c1', {
      writer: {
        write: (events) => {
          if (!healthy) return Promise.reject(Object.assign(new Error('db down'), { code: '57P01' }));
          return real.write(events);
        },
      },
    });
    await c.ensureGroup();
    await add(event(), event(), event());
    await expect(c.tick()).rejects.toThrow('db down');
    healthy = true;
    await sleep(120);
    const r = await c.reclaim();
    expect(r.inserted).toBe(3);
    expect(await rowCount()).toBe(3);
  });

  it('two consumers in one group split the work without overlap', async () => {
    const a = consumer('a', { config: { ...survivorConfig(), consumerName: 'a', batchSize: 5 } });
    const b = consumer('b', { config: { ...survivorConfig(), consumerName: 'b', batchSize: 5 } });
    await a.ensureGroup();
    await add(...Array.from({ length: 10 }, () => event()));
    const [ra, rb] = await Promise.all([a.tick(), b.tick()]);
    expect((ra?.inserted ?? 0) + (rb?.inserted ?? 0)).toBe(10);
    expect(ra?.inserted).toBe(5);
    expect(rb?.inserted).toBe(5);
    expect(await rowCount()).toBe(10);
  });

  it('trims acknowledged entries but never pending ones', async () => {
    const c = consumer('c1');
    const stuck = consumer('stuck');
    await c.ensureGroup();
    await add(...Array.from({ length: 300 }, () => event()));
    await stuck.readNew(); // 100 entries pending under "stuck"
    await c.tick(); // next 100 processed
    await c.tick(); // last 100 processed
    await c.trim();
    // The oldest pending entry is the very first one, so nothing may be trimmed.
    expect(await redis.xlen(stream)).toBe(300);
    await sleep(150);
    await c.reclaim();
    expect(await pendingCount()).toBe(0);
    await add(event());
    await c.tick();
    await c.trim();
    expect(await redis.xlen(stream)).toBeLessThan(300);
  });
});

function survivorConfig() {
  return {
    consumerName: 'survivor',
    batchSize: 100,
    blockMs: 50,
    claimIdleMs: 100,
    claimIntervalMs: 0,
    maxDeliveries: 3,
    dlqMaxLen: 1000,
    trimIntervalMs: 0,
  };
}

function chunk(fields: string[]): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < fields.length; i += 2) out.push([fields[i]!, fields[i + 1]!]);
  return out;
}
