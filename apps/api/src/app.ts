import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { HttpError } from './auth.js';
import type { ApiContext } from './context.js';
import { alertRoutes } from './routes/alerts.js';
import { analyticsRoutes } from './routes/analytics.js';
import { authRoutes } from './routes/auth.js';
import { dashboardRoutes } from './routes/dashboards.js';
import { projectRoutes } from './routes/projects.js';

export async function buildApiApp(ctx: ApiContext, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    ...(ctx.log && opts.logger !== false ? { loggerInstance: ctx.log as FastifyBaseLogger } : { logger: false }),
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: true,
    bodyLimit: 256 * 1024,
  });

  await app.register(cookie);
  // Global limit is generous (dashboards fire many parallel queries); login has its own tighter one.
  await app.register(rateLimit, { max: 1200, timeWindow: '1 minute', allowList: (req) => req.url.endsWith('/stream') });

  // Mutations must be JSON: a cross-site form post can't set this content type
  // without a CORS preflight, which (with SameSite=Lax cookies) closes CSRF.
  app.addHook('preHandler', async (req) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.headers['content-length'] !== '0' && req.body !== undefined) {
      const type = req.headers['content-type'] ?? '';
      if (!type.startsWith('application/json')) throw new HttpError(415, 'content-type must be application/json');
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions.url ?? 'unknown';
    if (route.endsWith('/stream')) return;
    ctx.metrics.http.observe({ method: req.method, route, status: String(reply.statusCode) }, reply.elapsedTime / 1000);
  });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : (err.statusCode ?? 500);
    if (status >= 500) req.log.error({ err }, 'request failed');
    reply.code(status).send({ error: status >= 500 ? 'internal error' : err.message });
  });

  app.get('/healthz', async (_req, reply) => {
    const [db, redis] = await Promise.all([
      ctx.pool.query('SELECT 1').then(() => true, () => false),
      ctx.redis.ping().then((p) => p === 'PONG', () => false),
    ]);
    return reply.code(db && redis ? 200 : 503).send({ ok: db && redis, db, redis });
  });

  authRoutes(app, ctx);
  projectRoutes(app, ctx);
  analyticsRoutes(app, ctx);
  dashboardRoutes(app, ctx);
  alertRoutes(app, ctx);

  app.get('/api/system/health', async (req) => {
    await ctx.access.requireUser(req);
    return ctx.system.snapshot();
  });

  return app;
}
