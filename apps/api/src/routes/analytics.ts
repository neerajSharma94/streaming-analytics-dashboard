import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { DIMENSIONS, type Annotation } from '@driftline/shared';
import { HttpError } from '../auth.js';
import type { ApiContext } from '../context.js';
import { csvRow, filterParam, idParams, parse, projectParams, range, timeseriesQuery } from '../http.js';
import { breakdown } from '../queries/breakdown.js';
import { eventNames, listEvents, listSessions, sessionTimeline } from '../queries/explorer.js';
import { funnel } from '../queries/funnel.js';
import { overview } from '../queries/overview.js';
import { retention } from '../queries/retention.js';
import { timeseries } from '../queries/timeseries.js';
import { readLiveSnapshot } from '../live/snapshot.js';

const breakdownQuery = range.and(
  z.object({
    dimension: z.enum([...DIMENSIONS, 'event']),
    event: z.string().min(1).max(128).optional(),
    filter: filterParam,
    limit: z.coerce.number().int().min(1).max(10_000).default(100),
  }),
);

const funnelBody = range.and(
  z.object({
    steps: z.array(z.string().min(1).max(128)).min(2).max(8),
    windowMinutes: z.number().int().min(1).max(30 * 24 * 60).default(60),
  }),
);

const retentionQuery = range.and(
  z.object({
    period: z.enum(['day', 'week']).default('day'),
    startEvent: z.string().min(1).max(128).optional(),
    returnEvent: z.string().min(1).max(128).optional(),
  }),
);

const eventsQuery = range.and(
  z.object({
    event: z.string().min(1).max(128).optional(),
    distinctId: z.string().min(1).max(128).optional(),
    filter: filterParam,
    cursor: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
);

const sessionsQuery = range.and(
  z.object({
    limit: z.coerce.number().int().min(1).max(500).default(50),
    distinctId: z.string().min(1).max(128).optional(),
  }),
);

const annotationBody = z.object({
  ts: z.number().int().positive(),
  kind: z.enum(['deploy', 'incident', 'note']),
  title: z.string().trim().min(1).max(140),
});

const CSV_EXPORT_MAX = 100_000;

export function analyticsRoutes(app: FastifyInstance, ctx: ApiContext): void {
  const { q, cache } = ctx;

  app.get('/api/projects/:pid/overview', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const r = parse(range, req.query);
    return cache.wrap('overview', [pid, r], () => overview(q, pid, r.from, r.to));
  });

  app.get('/api/projects/:pid/timeseries', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const p = parse(timeseriesQuery, req.query);
    return cache.wrap('ts', [pid, p], () => timeseries(q, { projectId: pid, ...p }), 5);
  });

  app.get('/api/projects/:pid/breakdown', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const p = parse(breakdownQuery, req.query);
    return cache.wrap('breakdown', [pid, p], () => breakdown(q, { projectId: pid, ...p }));
  });

  app.post('/api/projects/:pid/funnel', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const p = parse(funnelBody, req.body);
    return cache.wrap('funnel', [pid, p], () => funnel(q, { projectId: pid, ...p }), 30);
  });

  app.get('/api/projects/:pid/retention', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const p = parse(retentionQuery, req.query);
    return cache.wrap(
      'retention',
      [pid, p],
      () =>
        retention(q, {
          projectId: pid,
          from: p.from,
          to: p.to,
          period: p.period,
          startEvent: p.startEvent ?? null,
          returnEvent: p.returnEvent ?? null,
        }),
      60,
    );
  });

  app.get('/api/projects/:pid/event-names', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const r = parse(range, req.query);
    return cache.wrap('names', [pid, r], () => eventNames(q, pid, r.from, r.to), 30);
  });

  // Raw events and sessions carry user identifiers: members only, never via share links.
  app.get('/api/projects/:pid/events', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const p = parse(eventsQuery, req.query);
    return listEvents(q, { projectId: pid, ...p });
  });

  app.get('/api/projects/:pid/events.csv', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const p = parse(eventsQuery, req.query);
    reply.raw.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="events-${pid}-${new Date(p.from).toISOString().slice(0, 10)}.csv"`,
    });
    reply.hijack();
    // Stream page by page with the keyset cursor: constant memory for any export size.
    reply.raw.write(csvRow(['timestamp', 'event', 'distinct_id', 'session_id', 'path', 'referrer', 'country', 'device', 'browser', 'os', 'properties']));
    let cursor: string | undefined;
    let written = 0;
    try {
      do {
        const page = await listEvents(q, { projectId: pid, ...p, limit: 5000, cursor });
        for (const e of page.events) {
          const ok = reply.raw.write(
            csvRow([new Date(e.ts).toISOString(), e.name, e.distinctId, e.sessionId, e.path, e.referrer, e.country, e.device, e.browser, e.os, e.properties]),
          );
          if (!ok) await new Promise((r) => reply.raw.once('drain', r));
        }
        written += page.events.length;
        cursor = page.nextCursor ?? undefined;
      } while (cursor && written < CSV_EXPORT_MAX && !reply.raw.destroyed);
    } finally {
      reply.raw.end();
    }
  });

  app.get('/api/projects/:pid/sessions', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const p = parse(sessionsQuery, req.query);
    return listSessions(q, pid, p.from, p.to, p.limit, p.distinctId);
  });

  app.get('/api/projects/:pid/sessions/:sid', async (req) => {
    const { pid, sid } = parse(projectParams.extend({ sid: z.string().min(1).max(128) }), req.params);
    await ctx.access.read(req, pid, false);
    const s = await sessionTimeline(q, pid, sid);
    if (!s) throw new HttpError(404, 'session not found');
    return s;
  });

  app.get('/api/projects/:pid/live', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    return readLiveSnapshot(ctx.redis, pid);
  });

  app.get('/api/projects/:pid/stream', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    reply.hijack();
    const remove = ctx.hub.add(pid, reply.raw);
    req.raw.on('close', remove);
  });

  app.get('/api/projects/:pid/annotations', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid);
    const r = parse(range, req.query);
    const rows = await ctx.pool.query<{ id: number; ts: Date; kind: Annotation['kind']; title: string; created_at: Date }>(
      `SELECT id, ts, kind, title, created_at FROM annotations
       WHERE project_id = $1 AND ts >= to_timestamp($2 / 1000.0) AND ts < to_timestamp($3 / 1000.0) ORDER BY ts`,
      [pid, r.from, r.to],
    );
    return rows.rows.map(
      (a): Annotation => ({ id: a.id, projectId: pid, ts: a.ts.getTime(), kind: a.kind, title: a.title, createdAt: a.created_at.toISOString() }),
    );
  });

  app.post('/api/projects/:pid/annotations', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.write(req, pid);
    const b = parse(annotationBody, req.body);
    const r = await ctx.pool.query<{ id: number; created_at: Date }>(
      'INSERT INTO annotations (project_id, ts, kind, title) VALUES ($1, to_timestamp($2 / 1000.0), $3, $4) RETURNING id, created_at',
      [pid, b.ts, b.kind, b.title],
    );
    const a: Annotation = { id: r.rows[0]!.id, projectId: pid, ts: b.ts, kind: b.kind, title: b.title, createdAt: r.rows[0]!.created_at.toISOString() };
    return reply.code(201).send(a);
  });

  app.delete('/api/projects/:pid/annotations/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query('DELETE FROM annotations WHERE id = $1 AND project_id = $2', [id, pid]);
    if (!r.rowCount) throw new HttpError(404, 'annotation not found');
    return { ok: true };
  });
}
