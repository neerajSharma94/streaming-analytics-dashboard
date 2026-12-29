import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import type { Redis } from '@driftline/node-kit';
import {
  batchSchema,
  clientEventSchema,
  encodeStreamEntry,
  enrichEvent,
  KEYS,
  LIMITS,
  type EnrichedEvent,
} from '@driftline/shared';
import type { BackpressureMonitor } from './backpressure.js';
import type { IngestConfig } from './config.js';
import type { ApiKeyResolver } from './keys.js';
import type { IngestMetrics } from './metrics.js';
import type { TokenBucket } from './rate-limit.js';

export interface IngestDeps {
  config: IngestConfig;
  redis: Redis;
  keys: Pick<ApiKeyResolver, 'resolve'>;
  bucket: Pick<TokenBucket, 'take' | 'limit'>;
  backpressure: Pick<BackpressureMonitor, 'reason'>;
  metrics: IngestMetrics;
  logger?: Logger | boolean;
  now?: () => number;
}

interface Rejection {
  index: number;
  message: string;
}

function extractKey(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) return auth.slice(7).trim();
  const header = req.headers['x-api-key'];
  if (typeof header === 'string') return header;
  // navigator.sendBeacon can't set headers, so allow ?api_key= as a fallback.
  const q = (req.query as Record<string, unknown> | undefined)?.api_key;
  return typeof q === 'string' ? q : undefined;
}

export async function buildIngestApp(deps: IngestDeps): Promise<FastifyInstance> {
  const { config, redis, metrics } = deps;
  const now = deps.now ?? Date.now;
  const app = Fastify({
    ...(typeof deps.logger === 'object'
      ? { loggerInstance: deps.logger as FastifyBaseLogger }
      : { logger: deps.logger ?? false }),
    bodyLimit: LIMITS.maxBatchBytes,
    trustProxy: true,
    logController: new LogController({ disableRequestLogging: true }),
  });

  await app.register(cors, { origin: true, methods: ['POST', 'OPTIONS'], maxAge: 86_400 });
  await app.register(rateLimit, {
    max: config.requestsPerMinutePerIp,
    timeWindow: '1 minute',
    keyGenerator: (req) => req.ip,
    allowList: (req) => req.url === '/healthz',
  });

  let inFlight = 0;

  const reply503 = (reply: FastifyReply, reason: string, retryAfterSec: number) => {
    metrics.shed.inc({ reason });
    metrics.requests.inc({ status: '503' });
    return reply
      .code(503)
      .header('retry-after', String(retryAfterSec))
      .send({ error: 'overloaded', reason, retryAfterSec });
  };

  const ingest = async (req: FastifyRequest, reply: FastifyReply, rawEvents: unknown[]) => {
    // 1. Shed load before doing any work.
    const pressure = deps.backpressure.reason;
    if (pressure) return reply503(reply, pressure, 5);
    if (inFlight >= config.maxInFlight) return reply503(reply, 'in_flight', 1);

    // 2. Authenticate.
    const key = extractKey(req);
    if (!key) {
      metrics.requests.inc({ status: '401' });
      return reply.code(401).send({ error: 'missing api key' });
    }
    const projectId = await deps.keys.resolve(key);
    if (projectId === null) {
      metrics.requests.inc({ status: '401' });
      return reply.code(401).send({ error: 'invalid api key' });
    }

    // 3. Spend tokens: one per event.
    const decision = await deps.bucket.take(projectId, rawEvents.length);
    reply.header('x-ratelimit-limit', String(deps.bucket.limit));
    reply.header('x-ratelimit-remaining', String(Math.max(0, decision.remaining)));
    if (!decision.allowed) {
      metrics.rateLimited.inc();
      metrics.requests.inc({ status: '429' });
      const retryAfterSec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
      return reply.code(429).header('retry-after', String(retryAfterSec)).send({ error: 'rate limited', retryAfterSec });
    }

    inFlight++;
    metrics.inFlight.set(inFlight);
    const end = metrics.batchDuration.startTimer();
    try {
      // 4. Validate and enrich each event independently: one bad event must not sink the batch.
      const receivedAt = now();
      const accepted: EnrichedEvent[] = [];
      const rejected: Rejection[] = [];
      const userAgent = req.headers['user-agent'];
      rawEvents.forEach((raw, index) => {
        const parsed = clientEventSchema.safeParse(raw);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          rejected.push({ index, message: `${issue?.path.join('.') || 'event'}: ${issue?.message ?? 'invalid'}` });
          return;
        }
        const r = enrichEvent(parsed.data, {
          projectId,
          now: receivedAt,
          generateId: randomUUID,
          ...(userAgent ? { userAgent } : {}),
        });
        if (r.ok) accepted.push(r.event);
        else rejected.push({ index, message: r.error });
      });

      // 5. Append to the stream in one round trip.
      if (accepted.length > 0) {
        const pipeline = redis.pipeline();
        for (const e of accepted) pipeline.xadd(KEYS.ingestStream, '*', ...encodeStreamEntry(e));
        const results = await pipeline.exec();
        const failed = results?.find(([err]) => err);
        if (failed) {
          // Most likely Redis hit maxmemory (noeviction). Nothing partial is
          // reported as accepted: the client retries the batch, and the
          // processor dedupes any entries that did make it in.
          req.log.warn({ err: failed[0] }, 'stream append failed');
          return reply503(reply, 'stream_unavailable', 2);
        }
      }

      metrics.events.inc({ result: 'accepted' }, accepted.length);
      if (rejected.length) metrics.events.inc({ result: 'rejected' }, rejected.length);
      metrics.batchSize.observe(accepted.length);

      if (accepted.length === 0) {
        metrics.requests.inc({ status: '400' });
        return reply.code(400).send({ error: 'no valid events', accepted: 0, rejected });
      }
      metrics.requests.inc({ status: '202' });
      return reply.code(202).send({ accepted: accepted.length, rejected });
    } finally {
      end();
      inFlight--;
      metrics.inFlight.set(inFlight);
    }
  };

  app.post('/v1/batch', async (req, reply) => {
    const parsed = batchSchema.safeParse(req.body);
    if (!parsed.success) {
      metrics.requests.inc({ status: '400' });
      const issue = parsed.error.issues[0];
      return reply.code(400).send({ error: `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid batch'}` });
    }
    return ingest(req, reply, parsed.data.batch);
  });

  // Single-event convenience endpoint (same pipeline, batch of one).
  app.post('/v1/track', async (req, reply) => {
    if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
      metrics.requests.inc({ status: '400' });
      return reply.code(400).send({ error: 'body must be a JSON object' });
    }
    return ingest(req, reply, [req.body]);
  });

  app.get('/healthz', async (_req, reply) => {
    const pong = await redis.ping().catch(() => null);
    return reply.code(pong === 'PONG' ? 200 : 503).send({ ok: pong === 'PONG', backpressure: deps.backpressure.reason });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'ingest error');
    metrics.requests.inc({ status: String(status) });
    reply.code(status).send({ error: status >= 500 ? 'internal error' : err.message });
  });

  return app;
}
