import { enrichedEventSchema, type EnrichedEvent } from './events.js';

/** Redis key layout shared by every service. One place, so nobody typos a stream name. */
export const KEYS = {
  ingestStream: 'dl:events',
  deadLetterStream: 'dl:events:dlq',
  consumerGroup: 'processors',
  /** Pub/sub channel carrying per-batch live deltas for one project. */
  liveChannel: (projectId: number) => `dl:live:${projectId}`,
  livePattern: 'dl:live:*',
  /** Pub/sub channel for in-app notifications (alerts firing / resolving). */
  notifyChannel: (projectId: number) => `dl:notify:${projectId}`,
  notifyPattern: 'dl:notify:*',
  /** Per-second event counter, short TTL. */
  liveSecond: (projectId: number, epochSecond: number) => `dl:live:${projectId}:s:${epochSecond}`,
  /** Per-minute HyperLogLog of distinct ids, short TTL. */
  liveUsersMinute: (projectId: number, epochMinute: number) => `dl:live:${projectId}:u:${epochMinute}`,
  apiKeyCache: (keyHash: string) => `dl:apikey:${keyHash}`,
  alertsLeader: 'dl:alerts:leader',
  processorHeartbeat: (consumer: string) => `dl:processor:hb:${consumer}`,
} as const;

/** Stream entries carry a single JSON field; it keeps XADD cheap and decoding total. */
export function encodeStreamEntry(e: EnrichedEvent): [string, string] {
  return ['e', JSON.stringify(e)];
}

export type DecodeResult = { ok: true; event: EnrichedEvent } | { ok: false; error: string };

export function decodeStreamEntry(fields: string[]): DecodeResult {
  const idx = fields.indexOf('e');
  const raw = idx >= 0 ? fields[idx + 1] : undefined;
  if (raw === undefined) return { ok: false, error: 'missing payload field' };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'payload is not valid JSON' };
  }
  const parsed = enrichedEventSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `schema: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? ''}`.trim() };
  }
  return { ok: true, event: parsed.data };
}

/** Message published on the live channel after a batch commits. */
export interface LiveDelta {
  projectId: number;
  /** Count of newly inserted (deduplicated) events in this batch. */
  inserted: number;
  /** Per-event-name counts within the batch. */
  byName: Record<string, number>;
  /** A small sample of the newest events for the live tail. */
  sample: LiveTailEvent[];
  at: number;
}

export interface LiveTailEvent {
  messageId: string;
  name: string;
  distinctId: string;
  sessionId: string | null;
  ts: number;
  path: string | null;
  country: string | null;
  device: string;
  browser: string;
  referrer: string | null;
}

/** Compare two Redis stream ids ("ms-seq"). */
export function compareStreamIds(a: string, b: string): number {
  const [am = '0', as = '0'] = a.split('-');
  const [bm = '0', bs = '0'] = b.split('-');
  const d = BigInt(am) - BigInt(bm);
  if (d !== 0n) return d < 0n ? -1 : 1;
  const s = BigInt(as) - BigInt(bs);
  return s === 0n ? 0 : s < 0n ? -1 : 1;
}
