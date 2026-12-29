/**
 * Request validation for the demo backend. These mirror the zod schemas in
 * apps/api/src/http.ts and routes/analytics.ts (built from the same shared
 * pieces), so the demo rejects exactly what the real API rejects.
 */
import { z } from 'zod';
import { DIMENSIONS, INTERVALS, pickInterval, type Dimension } from '@driftline/shared';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new HttpError(400, `${issue?.path.join('.') || 'request'}: ${issue?.message ?? 'invalid'}`);
  }
  return r.data;
}

const MAX_RANGE = 400 * 86_400_000;

export const range = z
  .object({ from: z.coerce.number().int().positive(), to: z.coerce.number().int().positive() })
  .refine((r) => r.to > r.from, { message: '`to` must be after `from`' })
  .refine((r) => r.to - r.from <= MAX_RANGE, { message: 'range too large' });

export const filterParam = z
  .string()
  .max(300)
  .optional()
  .transform((v, ctx): { dimension: Dimension; value: string } | undefined => {
    if (!v) return undefined;
    const i = v.indexOf(':');
    const dimension = v.slice(0, i) as Dimension;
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
    const auto = pickInterval(r.to - r.from);
    const minimum = pickInterval(r.to - r.from, 1500);
    const order = INTERVALS as readonly string[];
    let interval = r.interval ?? auto;
    if (order.indexOf(interval) < order.indexOf(minimum)) interval = minimum;
    return { ...r, interval };
  });

export const breakdownQuery = range.and(
  z.object({
    dimension: z.enum([...DIMENSIONS, 'event']),
    event: z.string().min(1).max(128).optional(),
    filter: filterParam,
    limit: z.coerce.number().int().min(1).max(10_000).default(100),
  }),
);

export const funnelBody = range.and(
  z.object({
    steps: z.array(z.string().min(1).max(128)).min(2).max(8),
    windowMinutes: z.number().int().min(1).max(30 * 24 * 60).default(60),
  }),
);

export const retentionQuery = range.and(
  z.object({
    period: z.enum(['day', 'week']).default('day'),
    startEvent: z.string().min(1).max(128).optional(),
    returnEvent: z.string().min(1).max(128).optional(),
  }),
);

export const eventsQuery = range.and(
  z.object({
    event: z.string().min(1).max(128).optional(),
    distinctId: z.string().min(1).max(128).optional(),
    filter: filterParam,
    cursor: z.string().max(400).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  }),
);

export const sessionsQuery = range.and(
  z.object({
    limit: z.coerce.number().int().min(1).max(500).default(50),
    distinctId: z.string().min(1).max(128).optional(),
  }),
);

export const annotationBody = z.object({
  ts: z.number().int().positive(),
  kind: z.enum(['deploy', 'incident', 'note']),
  title: z.string().trim().min(1).max(140),
});

export const loginBody = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: z.string().min(1).max(200) });
export const nameBody = z.object({ name: z.string().trim().min(1).max(80) });
export const keyBody = z.object({ label: z.string().trim().min(1).max(80) });
export const readBody = z.object({ ids: z.array(z.number().int().positive()).max(500).optional() });
