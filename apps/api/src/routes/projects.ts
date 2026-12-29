import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { apiKeyPrefix, generateApiKey, hashApiKey, withTransaction } from '@driftline/db';
import type { ApiKey } from '@driftline/shared';
import { HttpError } from '../auth.js';
import type { ApiContext } from '../context.js';
import { idParams, parse, projectParams } from '../http.js';

const createBody = z.object({ name: z.string().trim().min(1).max(80) });
const keyBody = z.object({ label: z.string().trim().min(1).max(80) });

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'project'
  );
}

interface KeyRow {
  id: number;
  project_id: number;
  label: string;
  prefix: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

const toKey = (r: KeyRow): ApiKey => ({
  id: r.id,
  projectId: r.project_id,
  label: r.label,
  prefix: r.prefix,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
  revokedAt: r.revoked_at?.toISOString() ?? null,
});

export function projectRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.post('/api/projects', async (req, reply) => {
    const userId = await ctx.access.requireUser(req);
    const { name } = parse(createBody, req.body);
    const writeKey = generateApiKey();
    const project = await withTransaction(ctx.pool, async (c) => {
      const base = slugify(name);
      const taken = await c.query<{ slug: string }>(`SELECT slug FROM projects WHERE slug = $1 OR slug LIKE $1 || '-%'`, [base]);
      const slug = taken.rowCount ? `${base}-${taken.rowCount + 1}` : base;
      const p = await c.query<{ id: number; created_at: Date }>(
        'INSERT INTO projects (name, slug) VALUES ($1, $2) RETURNING id, created_at',
        [name, slug],
      );
      const id = p.rows[0]!.id;
      await c.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')`, [id, userId]);
      await c.query('INSERT INTO api_keys (project_id, label, prefix, key_hash) VALUES ($1, $2, $3, $4)', [
        id,
        'Default write key',
        apiKeyPrefix(writeKey),
        hashApiKey(writeKey),
      ]);
      return { id, name, slug, timezone: 'UTC', createdAt: p.rows[0]!.created_at.toISOString(), role: 'owner' as const };
    });
    ctx.access.invalidateMembership(userId, project.id);
    // The plaintext key is returned exactly once.
    return reply.code(201).send({ project, writeKey });
  });

  app.get('/api/projects/:pid/keys', async (req) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query<KeyRow>('SELECT * FROM api_keys WHERE project_id = $1 ORDER BY id', [pid]);
    return r.rows.map(toKey);
  });

  app.post('/api/projects/:pid/keys', async (req, reply) => {
    const { pid } = parse(projectParams, req.params);
    await ctx.access.write(req, pid);
    const { label } = parse(keyBody, req.body);
    const key = generateApiKey();
    const r = await ctx.pool.query<KeyRow>(
      'INSERT INTO api_keys (project_id, label, prefix, key_hash) VALUES ($1, $2, $3, $4) RETURNING *',
      [pid, label, apiKeyPrefix(key), hashApiKey(key)],
    );
    return reply.code(201).send({ key: toKey(r.rows[0]!), plaintext: key });
  });

  app.delete('/api/projects/:pid/keys/:id', async (req) => {
    const { pid, id } = parse(idParams, req.params);
    await ctx.access.write(req, pid);
    const r = await ctx.pool.query<KeyRow>(
      'UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 AND project_id = $2 RETURNING *',
      [id, pid],
    );
    if (!r.rows[0]) throw new HttpError(404, 'key not found');
    return toKey(r.rows[0]);
  });
}
