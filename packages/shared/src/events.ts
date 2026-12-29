import { z } from 'zod';

/** Hard limits that keep one client from blowing up a batch, a stream entry or a row. */
export const LIMITS = {
  maxBatchEvents: 500,
  maxBatchBytes: 1_000_000,
  maxProperties: 50,
  maxPropertyKeyLength: 64,
  maxStringLength: 1024,
  /** Events older than this are rejected (backfills beyond it belong in an import job). */
  maxPastMs: 90 * 24 * 60 * 60 * 1000,
  /** Client clocks drift; tolerate a little future skew and clamp it. */
  maxFutureMs: 5 * 60 * 1000,
} as const;

const eventName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[$A-Za-z0-9_.:\- ]+$/, 'event names may only contain letters, digits, space and _ . : - $');

const id = z.string().min(1).max(128);

const propertyValue = z.union([
  z.string().max(LIMITS.maxStringLength),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);

export const propertiesSchema = z
  .record(z.string().min(1).max(LIMITS.maxPropertyKeyLength), propertyValue)
  .refine((p) => Object.keys(p).length <= LIMITS.maxProperties, {
    message: `at most ${LIMITS.maxProperties} properties per event`,
  });

const timestamp = z.union([z.iso.datetime({ offset: true }), z.number().int().positive()]);

export const contextSchema = z
  .object({
    page: z
      .object({
        path: z.string().max(LIMITS.maxStringLength).optional(),
        url: z.string().max(2048).optional(),
        referrer: z.string().max(2048).optional(),
        title: z.string().max(LIMITS.maxStringLength).optional(),
      })
      .optional(),
    userAgent: z.string().max(512).optional(),
    locale: z.string().max(32).optional(),
    /** ISO-3166 alpha-2. Real deployments resolve this from the IP at the edge. */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    screen: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
  })
  .strict();

export const clientEventSchema = z
  .object({
    /** Client-generated idempotency key. Retries of the same event must reuse it. */
    messageId: z.string().min(8).max(64).optional(),
    type: z.enum(['track', 'page', 'identify']).default('track'),
    event: eventName.optional(),
    userId: id.optional(),
    anonymousId: id.optional(),
    sessionId: id.optional(),
    timestamp: timestamp.optional(),
    properties: propertiesSchema.optional(),
    context: contextSchema.optional(),
  })
  .strict()
  .refine((e) => e.userId !== undefined || e.anonymousId !== undefined, {
    message: 'either userId or anonymousId is required',
    path: ['anonymousId'],
  })
  .refine((e) => e.type !== 'track' || e.event !== undefined, {
    message: 'track events need an event name',
    path: ['event'],
  });

export type ClientEvent = z.input<typeof clientEventSchema>;
export type ParsedClientEvent = z.output<typeof clientEventSchema>;

export const batchSchema = z
  .object({
    batch: z.array(z.unknown()).min(1).max(LIMITS.maxBatchEvents),
    sentAt: timestamp.optional(),
  })
  .strict();

/**
 * The normalized event that travels through the Redis stream and lands in
 * TimescaleDB. Everything the processor needs is already resolved here so the
 * consumer never has to look anything up.
 */
export const enrichedEventSchema = z.object({
  projectId: z.number().int().positive(),
  messageId: z.string().min(1).max(80),
  name: z.string().min(1).max(128),
  type: z.enum(['track', 'page', 'identify']),
  distinctId: z.string().min(1).max(128),
  sessionId: z.string().max(128).nullable(),
  ts: z.number().int().positive(),
  receivedAt: z.number().int().positive(),
  path: z.string().max(LIMITS.maxStringLength).nullable(),
  referrer: z.string().max(255).nullable(),
  country: z.string().length(2).nullable(),
  device: z.enum(['desktop', 'mobile', 'tablet', 'bot', 'unknown']),
  browser: z.string().max(32),
  os: z.string().max(32),
  properties: z.record(z.string(), propertyValue),
});

export type EnrichedEvent = z.infer<typeof enrichedEventSchema>;

export const PAGEVIEW_EVENT = '$pageview';
export const IDENTIFY_EVENT = '$identify';
