import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { Registry } from 'prom-client';
import type { FastifyInstance } from 'fastify';
import { apiKeyPrefix, hashApiKey, type Pool } from '@driftline/db';
import { createTestProject, resetData, setupTestDatabase, TEST_REDIS_URL } from '@driftline/db/testing';
import { decodeStreamEntry, KEYS } from '@driftline/shared';
import { buildIngestApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { ApiKeyResolver } from '../../src/keys.js';
import { createIngestMetrics } from '../../src/metrics.js';
import { TokenBucket } from '../../src/rate-limit.js';
import type { PressureReason } from '../../src/backpressure.js';

const KEY = 'dl_live_test_ingest_key_123';
let pool: Pool;
let redis: Redis;
let app: FastifyInstance;
let projectId: number;
let pressure: PressureReason = null;
let bucket: TokenBucket;

async function post(body: unknown, headers: Record<string, string> = { 'x-api-key': KEY }) {
  return app.inject({ method: 'POST', url: '/v1/batch', payload: body as object, headers });
}

beforeAll(async () => {
  pool = await setupTestDatabase();
  redis = new Redis(TEST_REDIS_URL);
  await resetData(pool);
  projectId = await createTestProject(pool);
  await pool.query('INSERT INTO api_keys (project_id, label, prefix, key_hash) VALUES ($1, $2, $3, $4)', [
    projectId,
    'test',
    apiKeyPrefix(KEY),
    hashApiKey(KEY),
  ]);
  bucket = new TokenBucket(redis, 50, 10);
  app = await buildIngestApp({
    config: { ...loadConfig(), requestsPerMinutePerIp: 10_000 },
    redis,
    keys: new ApiKeyResolver(pool),
    bucket,
    backpressure: {
      get reason() {
        return pressure;
      },
    },
    metrics: createIngestMetrics(new Registry()),
  });
});

afterAll(async () => {
  await app.close();
  await redis.quit();
  await pool.end();
});

beforeEach(async () => {
  pressure = null;
  await redis.del(KEYS.ingestStream, `dl:rl:${projectId}`);
});

describe('POST /v1/batch', () => {
  it('validates, enriches and appends accepted events to the stream', async () => {
    const res = await post({
      batch: [
        { type: 'page', anonymousId: 'a', messageId: 'client-message-1', context: { page: { path: '/x?y=1' } } },
        { event: 'signup', userId: 'u' },
        { event: 'no identity' },
      ],
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({
      accepted: 2,
      rejected: [{ index: 2, message: 'anonymousId: either userId or anonymousId is required' }],
    });
    const entries = (await redis.xrange(KEYS.ingestStream, '-', '+')) as [string, string[]][];
    expect(entries).toHaveLength(2);
    const first = decodeStreamEntry(entries[0]![1]);
    expect(first.ok && first.event).toMatchObject({ projectId, messageId: 'client-message-1', path: '/x', name: '$pageview' });
    expect(res.headers['x-ratelimit-limit']).toBe('50');
  });

  it('accepts Bearer auth and the single-event endpoint', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/track',
      payload: { event: 'ping', anonymousId: 'z' },
      headers: { authorization: `Bearer ${KEY}` },
    });
    expect(res.statusCode).toBe(202);
    expect(await redis.xlen(KEYS.ingestStream)).toBe(1);
  });

  it('rejects missing and unknown keys', async () => {
    expect((await post({ batch: [{ event: 'x', userId: 'u' }] }, {})).statusCode).toBe(401);
    expect((await post({ batch: [{ event: 'x', userId: 'u' }] }, { 'x-api-key': 'dl_live_nope' })).statusCode).toBe(401);
    expect(await redis.xlen(KEYS.ingestStream)).toBe(0);
  });

  it('rejects malformed batches with 400 and nothing appended', async () => {
    expect((await post({ events: [] })).statusCode).toBe(400);
    expect((await post({ batch: [] })).statusCode).toBe(400);
    const allBad = await post({ batch: [{ nope: true }] });
    expect(allBad.statusCode).toBe(400);
    expect(allBad.json().accepted).toBe(0);
    expect(await redis.xlen(KEYS.ingestStream)).toBe(0);
  });

  it('enforces the per-project token bucket by event count', async () => {
    const batch = (n: number) => ({ batch: Array.from({ length: n }, (_, i) => ({ event: 'x', userId: `u${i}` })) });
    expect((await post(batch(40))).statusCode).toBe(202);
    const limited = await post(batch(20)); // 40 + 20 > 50 burst
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(await redis.xlen(KEYS.ingestStream)).toBe(40);
  });

  it('sheds load with 503 + Retry-After under backpressure', async () => {
    pressure = 'consumer_lag';
    const res = await post({ batch: [{ event: 'x', userId: 'u' }] });
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json()).toMatchObject({ reason: 'consumer_lag' });
    expect(await redis.xlen(KEYS.ingestStream)).toBe(0);
  });

  it('rejects oversize bodies with 413', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/batch',
      headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
      payload: JSON.stringify({ batch: [{ event: 'x', userId: 'u', properties: { blob: 'a'.repeat(1_100_000) } }] }),
    });
    expect(res.statusCode).toBe(413);
  });
});
