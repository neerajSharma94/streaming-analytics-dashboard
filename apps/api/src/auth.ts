import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from '@driftline/db';

export const SESSION_COOKIE = 'dl_session';

export interface Access {
  projectId: number;
  role: 'owner' | 'viewer';
  via: 'session' | 'share';
  dashboardId?: number;
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export class SessionSigner {
  private key: Uint8Array;
  constructor(
    secret: string,
    private ttlDays: number,
  ) {
    this.key = new TextEncoder().encode(secret);
  }

  async sign(userId: number): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(String(userId))
      .setIssuedAt()
      .setExpirationTime(`${this.ttlDays}d`)
      .sign(this.key);
  }

  async verify(token: string): Promise<number | null> {
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ['HS256'] });
      const id = Number(payload.sub);
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  }

  get maxAgeSeconds(): number {
    return this.ttlDays * 86_400;
  }
}

interface CacheEntry<T> {
  value: T;
  expires: number;
}

/**
 * Resolves who may read a project: a logged-in member (owner/viewer) or the
 * holder of a dashboard share token (read-only, that project only).
 * Lookups are cached briefly in-process; membership changes apply within 15 s.
 */
export class AccessResolver {
  private members = new Map<string, CacheEntry<'owner' | 'viewer' | null>>();
  private shares = new Map<string, CacheEntry<{ projectId: number; dashboardId: number } | null>>();

  constructor(
    private pool: Pool,
    private signer: SessionSigner,
    private ttlMs = 15_000,
  ) {}

  async userId(req: FastifyRequest): Promise<number | null> {
    const token = req.cookies[SESSION_COOKIE];
    return token ? this.signer.verify(token) : null;
  }

  async requireUser(req: FastifyRequest): Promise<number> {
    const id = await this.userId(req);
    if (id === null) throw new HttpError(401, 'not signed in');
    return id;
  }

  private async role(userId: number, projectId: number): Promise<'owner' | 'viewer' | null> {
    const key = `${userId}:${projectId}`;
    const hit = this.members.get(key);
    if (hit && hit.expires > Date.now()) return hit.value;
    const r = await this.pool.query<{ role: 'owner' | 'viewer' }>(
      'SELECT role FROM project_members WHERE user_id = $1 AND project_id = $2',
      [userId, projectId],
    );
    const value = r.rows[0]?.role ?? null;
    this.members.set(key, { value, expires: Date.now() + this.ttlMs });
    return value;
  }

  async share(token: string): Promise<{ projectId: number; dashboardId: number } | null> {
    const hit = this.shares.get(token);
    if (hit && hit.expires > Date.now()) return hit.value;
    const r = await this.pool.query<{ project_id: number; id: number }>(
      'SELECT project_id, id FROM dashboards WHERE share_token = $1',
      [token],
    );
    const row = r.rows[0];
    const value = row ? { projectId: row.project_id, dashboardId: row.id } : null;
    this.shares.set(token, { value, expires: Date.now() + this.ttlMs });
    return value;
  }

  invalidateShare(token: string | null): void {
    if (token) this.shares.delete(token);
  }

  invalidateMembership(userId: number, projectId: number): void {
    this.members.delete(`${userId}:${projectId}`);
  }

  /** Read access via session membership, or via a share token for read-only analytics routes. */
  async read(req: FastifyRequest, projectId: number, allowShare = true): Promise<Access> {
    const userId = await this.userId(req);
    if (userId !== null) {
      const role = await this.role(userId, projectId);
      if (role) return { projectId, role, via: 'session' };
    }
    const token = allowShare ? shareTokenOf(req) : undefined;
    if (token) {
      const s = await this.share(token);
      if (s && s.projectId === projectId) return { projectId, role: 'viewer', via: 'share', dashboardId: s.dashboardId };
    }
    throw new HttpError(userId === null && !token ? 401 : 404, userId === null && !token ? 'not signed in' : 'project not found');
  }

  async write(req: FastifyRequest, projectId: number): Promise<Access & { userId: number }> {
    const userId = await this.requireUser(req);
    const role = await this.role(userId, projectId);
    if (!role) throw new HttpError(404, 'project not found');
    if (role !== 'owner') throw new HttpError(403, 'owner role required');
    return { projectId, role, via: 'session', userId };
  }
}

export function shareTokenOf(req: FastifyRequest): string | undefined {
  const h = req.headers['x-share-token'];
  if (typeof h === 'string' && h) return h;
  const q = (req.query as Record<string, unknown> | undefined)?.share;
  return typeof q === 'string' && q ? q : undefined;
}

export function setSessionCookie(reply: FastifyReply, token: string, maxAge: number, secure: boolean): void {
  reply.setCookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge });
}
