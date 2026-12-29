import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { verifyPassword } from '@driftline/db';
import type { Project, User } from '@driftline/shared';
import { HttpError, SESSION_COOKIE, setSessionCookie } from '../auth.js';
import type { ApiContext } from '../context.js';
import { parse } from '../http.js';

const loginBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) });

export async function listProjects(ctx: ApiContext, userId: number): Promise<Project[]> {
  const r = await ctx.pool.query<{ id: number; name: string; slug: string; timezone: string; created_at: Date; role: Project['role'] }>(
    `SELECT p.id, p.name, p.slug, p.timezone, p.created_at, m.role
     FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE m.user_id = $1 ORDER BY p.id`,
    [userId],
  );
  return r.rows.map((p) => ({ id: p.id, name: p.name, slug: p.slug, timezone: p.timezone, createdAt: p.created_at.toISOString(), role: p.role }));
}

export function authRoutes(app: FastifyInstance, ctx: ApiContext): void {
  app.post(
    '/api/auth/login',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = parse(loginBody, req.body);
      const r = await ctx.pool.query<{ id: number; email: string; name: string; password_hash: string }>(
        'SELECT id, email, name, password_hash FROM users WHERE email = $1',
        [body.email],
      );
      const row = r.rows[0];
      // Verify against a dummy hash when the user doesn't exist so timing doesn't reveal accounts.
      const ok = await verifyPassword(
        body.password,
        row?.password_hash ?? 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      );
      if (!row || !ok) throw new HttpError(401, 'invalid email or password');
      setSessionCookie(reply, await ctx.signer.sign(row.id), ctx.signer.maxAgeSeconds, ctx.config.cookieSecure);
      const user: User = { id: row.id, email: row.email, name: row.name };
      return { user, projects: await listProjects(ctx, row.id) };
    },
  );

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req) => {
    const userId = await ctx.access.requireUser(req);
    const r = await ctx.pool.query<User>('SELECT id, email, name FROM users WHERE id = $1', [userId]);
    if (!r.rows[0]) throw new HttpError(401, 'not signed in');
    return { user: r.rows[0], projects: await listProjects(ctx, userId) };
  });
}
