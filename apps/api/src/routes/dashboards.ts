import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { randomToken } from '@driftline/db';
import { dashboardInputSchema, type Dashboard } from '@driftline/shared';
import { HttpError } from '../auth.js';
import type { ApiContext } from '../context.js';
import { idParams, parse, projectParams } from '../http.js';

interface Row {
  id: number;
  project_id: number;
  name: string;
  description: string;
  range: Dashboard['range'];
  widgets: Dashboard['widgets'];
  share_token: string | null;
  created_at: Date;
  updated_at: Date;
}

const toDashboard = (r: Row): Dashboard => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  description: r.description,
  range: r.range,
  widgets: r.widgets,
  shareToken: r.share_token,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

export function dashboardRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.get('/api/projects/:pid/dashboards', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.read(req, pid, false);
    const r = await ctx.pool.query<Row>('SELECT * FROM dashboards WHERE project_id = $1 ORDER BY updated_at DESC', [pid]);
    return r.rows.map(toDashboard);
  });

  app.get('/api/projects/:pid/dashboards/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    const access = await ctx.access.read(req, pid);
    if (access.via === 'share' && access.dashboardId !== id) throw new HttpError(404, 'dashboard not found');
    const r = await ctx.pool.query<Row>('SELECT * FROM dashboards WHERE id = $1 AND project_id = $2', [id, pid]);
    if (!r.rows[0]) throw new HttpError(404, 'dashboard not found');
    return toDashboard(r.rows[0]);
  });

  app.post('/api/projects/:pid/dashboards', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    const { userId } = await ctx.access.write(req, pid);
    const d = parse(dashboardInputSchema, req.body);
    const r = await ctx.pool.query<Row>(
      `INSERT INTO dashboards (project_id, name, description, range, widgets, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [pid, d.name, d.description, d.range, JSON.stringify(d.widgets), userId],
    );
    return reply.code(201).send(toDashboard(r.rows[0]!));
  });

  app.put('/api/projects/:pid/dashboards/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const d = parse(dashboardInputSchema, req.body);
    const r = await ctx.pool.query<Row>(
      `UPDATE dashboards SET name = $3, description = $4, range = $5, widgets = $6, updated_at = now()
       WHERE id = $1 AND project_id = $2 RETURNING *`,
      [id, pid, d.name, d.description, d.range, JSON.stringify(d.widgets)],
    );
    if (!r.rows[0]) throw new HttpError(404, 'dashboard not found');
    return toDashboard(r.rows[0]);
  });

  app.delete('/api/projects/:pid/dashboards/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query<{ share_token: string | null }>(
      'DELETE FROM dashboards WHERE id = $1 AND project_id = $2 RETURNING share_token',
      [id, pid],
    );
    if (!r.rows[0]) throw new HttpError(404, 'dashboard not found');
    ctx.access.invalidateShare(r.rows[0].share_token);
    return { ok: true };
  });

  // Share links: an unguessable token granting read-only access to this
  // dashboard's panels. Rotating (POST again) or revoking (DELETE) kills old links.
  app.post('/api/projects/:pid/dashboards/:id/share', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const old = await ctx.pool.query<{ share_token: string | null }>('SELECT share_token FROM dashboards WHERE id = $1 AND project_id = $2', [id, pid]);
    if (!old.rows[0]) throw new HttpError(404, 'dashboard not found');
    ctx.access.invalidateShare(old.rows[0].share_token);
    const r = await ctx.pool.query<Row>('UPDATE dashboards SET share_token = $3 WHERE id = $1 AND project_id = $2 RETURNING *', [
      id,
      pid,
      randomToken(24),
    ]);
    return toDashboard(r.rows[0]!);
  });

  app.delete('/api/projects/:pid/dashboards/:id/share', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const old = await ctx.pool.query<{ share_token: string | null }>('SELECT share_token FROM dashboards WHERE id = $1 AND project_id = $2', [id, pid]);
    if (!old.rows[0]) throw new HttpError(404, 'dashboard not found');
    ctx.access.invalidateShare(old.rows[0].share_token);
    const r = await ctx.pool.query<Row>('UPDATE dashboards SET share_token = NULL WHERE id = $1 RETURNING *', [id]);
    return toDashboard(r.rows[0]!);
  });

  /** Public entry point for a share link: which dashboard and project it opens. */
  app.get('/api/share/:token', async (req) => {
    const { token } = parse(z.object({ token: z.string().min(10).max(64) }), req.params);
    const s = await ctx.access.share(token);
    if (!s) throw new HttpError(404, 'link expired or revoked');
    const r = await ctx.pool.query<Row & { project_name: string }>(
      'SELECT d.*, p.name AS project_name FROM dashboards d JOIN projects p ON p.id = d.project_id WHERE d.id = $1',
      [s.dashboardId],
    );
    const row = r.rows[0];
    if (!row) throw new HttpError(404, 'link expired or revoked');
    return { dashboard: { ...toDashboard(row), shareToken: null }, project: { id: row.project_id, name: row.project_name } };
  });
}
