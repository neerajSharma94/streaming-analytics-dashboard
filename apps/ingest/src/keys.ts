import { hashApiKey, type Pool } from '@driftline/db';

interface CacheEntry {
  projectId: number | null;
  expires: number;
}

/**
 * Resolves write keys to project ids. Hot path: an in-process cache (positive
 * and negative entries) so a valid key costs one hash + one Map lookup, and a
 * flood of bad keys can't hammer the database. Revocation propagates within
 * one TTL.
 */
export class ApiKeyResolver {
  private cache = new Map<string, CacheEntry>();
  private used = new Set<string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private pool: Pool,
    private ttlMs = 30_000,
    private now: () => number = Date.now,
  ) {}

  async resolve(key: string): Promise<number | null> {
    const hash = hashApiKey(key);
    const hit = this.cache.get(hash);
    const now = this.now();
    if (hit && hit.expires > now) {
      if (hit.projectId !== null) this.used.add(hash);
      return hit.projectId;
    }
    const r = await this.pool.query<{ project_id: number }>(
      'SELECT project_id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL',
      [hash],
    );
    const projectId = r.rows[0]?.project_id ?? null;
    // Negative entries live shorter so a freshly created key works quickly.
    this.cache.set(hash, { projectId, expires: now + (projectId === null ? Math.min(this.ttlMs, 5_000) : this.ttlMs) });
    if (this.cache.size > 10_000) this.cache.delete(this.cache.keys().next().value as string);
    if (projectId !== null) this.used.add(hash);
    return projectId;
  }

  /** Batch "last used" updates once a minute instead of writing on every request. */
  startUsageFlusher(intervalMs = 60_000): void {
    this.timer = setInterval(() => void this.flushUsage(), intervalMs);
    this.timer.unref();
  }

  async flushUsage(): Promise<void> {
    if (this.used.size === 0) return;
    const hashes = [...this.used];
    this.used.clear();
    await this.pool
      .query('UPDATE api_keys SET last_used_at = now() WHERE key_hash = ANY($1)', [hashes])
      .catch(() => undefined);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
