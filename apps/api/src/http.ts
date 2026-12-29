import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Redis } from '@driftline/node-kit';
import { DIMENSIONS, INTERVALS, pickInterval } from '@driftline/shared';
import { HttpError } from './auth.js';
import type { ApiMetrics } from './metrics.js';
import type { Filter } from './queries/db.js';

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, `${issue?.path.join('.') || 'request'}: ${issue?.message ?? 'invalid'}`);
  }
  return r.data;
}

export const projectParams = z.object({ pid: z.coerce.number().int().positive() });
export const idParams = projectParams.extend({ id: z.coerce.number().int().positive() });

const MAX_RANGE = 400 * 86_400_000;

export const range = z
  .object({
    from: z.coerce.number().int().positive(),
    to: z.coerce.number().int().positive(),
  })
  .refine((r) => r.to > r.from, { message: '`to` must be after `from`' })
  .refine((r) => r.to - r.from <= MAX_RANGE, { message: 'range too large' });

/** `filter=country:US` → { dimension: 'country', value: 'US' } */
export const filterParam = z
  .string()
  .max(300)
  .optional()
  .transform((v, ctx): Filter | undefined => {
    if (!v) return undefined;
    const i = v.indexOf(':');
    const dimension = v.slice(0, i) as Filter['dimension'];
    if (i <= 0 || !(DIMENSIONS as readonly string[]).includes(dimension)) {
      ctx.addIssue({ code: 'custom', message: 'filter must look like dimension:value' });
      return z.NEVER;
    }
    return { dimension, value: v.slice(i + 1) };
  });

export const timeseriesQuery = z
  .object({
    from: z.coerce.number().int().positive(),
    to: z.coerce.number().int().positive(),
    interval: z.enum(INTERVALS).optional(),
    metric: z.enum(['events', 'users', 'sessions']).default('events'),
    events: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(',').filter(Boolean).slice(0, 5) : [])),
    filter: filterParam,
    compare: z
      .enum(['0', '1', 'true', 'false'])
      .optional()
      .transform((v) => v === '1' || v === 'true'),
  })
  .refine((r) => r.to > r.from, { message: '`to` must be after `from`' })
  .refine((r) => r.to - r.from <= MAX_RANGE, { message: 'range too large' })
  .transform((r) => {
    // Never return more than ~1,500 points regardless of what was asked.
    const auto = pickInterval(r.to - r.from);
    const minimum = pickInterval(r.to - r.from, 1500);
    const order = INTERVALS as readonly string[];
    let interval = r.interval ?? auto;
    if (order.indexOf(interval) < order.indexOf(minimum)) interval = minimum;
    return { ...r, interval };
  });

/**
 * Short-TTL response cache in Redis, shared by all API instances. Dashboards
 * re-request the same panels constantly (several viewers, auto-refresh); this
 * turns N identical queries in a window into one.
 */
export class ResponseCache {
  constructor(
    private redis: Redis,
    private ttlSeconds: number,
    private metrics?: ApiMetrics,
  ) {}

  async wrap<T>(namespace: string, key: unknown, fn: () => Promise<T>, ttlSeconds = this.ttlSeconds): Promise<T> {
    if (ttlSeconds <= 0) return fn();
    const k = `dl:cache:${namespace}:${createHash('sha1').update(JSON.stringify(key)).digest('base64url')}`;
    const hit = await this.redis.get(k).catch(() => null);
    if (hit !== null) {
      this.metrics?.cache.inc({ result: 'hit' });
      return JSON.parse(hit) as T;
    }
    this.metrics?.cache.inc({ result: 'miss' });
    const value = await fn();
    await this.redis.set(k, JSON.stringify(value), 'EX', ttlSeconds).catch(() => undefined);
    return value;
  }
}

/** RFC 4180 CSV field quoting, with a guard against spreadsheet formula injection. */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(values: unknown[]): string {
  return `${values.map(csvField).join(',')}\r\n`;
}
