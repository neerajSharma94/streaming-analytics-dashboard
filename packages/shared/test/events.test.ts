import { describe, expect, it } from 'vitest';
import { batchSchema, clientEventSchema, enrichEvent, LIMITS, type ParsedClientEvent } from '../src/index.js';

const now = Date.UTC(2026, 5, 1, 12, 0, 0);
const opts = { projectId: 7, now, generateId: () => 'generated-id-1' };

function parse(input: unknown): ParsedClientEvent {
  return clientEventSchema.parse(input);
}

describe('clientEventSchema', () => {
  it('accepts a minimal track event and defaults the type', () => {
    const e = parse({ event: 'signup', anonymousId: 'a1' });
    expect(e.type).toBe('track');
  });

  it('requires an identity', () => {
    const r = clientEventSchema.safeParse({ event: 'x' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toMatch(/userId or anonymousId/);
  });

  it('requires an event name for track but not for page', () => {
    expect(clientEventSchema.safeParse({ type: 'track', userId: 'u' }).success).toBe(false);
    expect(clientEventSchema.safeParse({ type: 'page', userId: 'u' }).success).toBe(true);
  });

  it('rejects unknown top-level keys (strict) and nested objects in properties', () => {
    expect(clientEventSchema.safeParse({ event: 'x', userId: 'u', foo: 1 }).success).toBe(false);
    expect(clientEventSchema.safeParse({ event: 'x', userId: 'u', properties: { a: { b: 1 } } }).success).toBe(false);
  });

  it('caps the number of properties', () => {
    const properties = Object.fromEntries(Array.from({ length: LIMITS.maxProperties + 1 }, (_, i) => [`k${i}`, i]));
    expect(clientEventSchema.safeParse({ event: 'x', userId: 'u', properties }).success).toBe(false);
  });

  it('rejects odd characters in event names', () => {
    expect(clientEventSchema.safeParse({ event: 'drop table;', userId: 'u' }).success).toBe(false);
    expect(clientEventSchema.safeParse({ event: 'Checkout Started', userId: 'u' }).success).toBe(true);
  });

  it('rejects non-finite numbers', () => {
    expect(clientEventSchema.safeParse({ event: 'x', userId: 'u', properties: { v: Infinity } }).success).toBe(false);
  });
});

describe('batchSchema', () => {
  it('bounds the batch size', () => {
    expect(batchSchema.safeParse({ batch: [] }).success).toBe(false);
    expect(batchSchema.safeParse({ batch: Array(LIMITS.maxBatchEvents + 1).fill({}) }).success).toBe(false);
    expect(batchSchema.safeParse({ batch: [{}] }).success).toBe(true);
  });
});

describe('enrichEvent', () => {
  it('normalizes page events', () => {
    const r = enrichEvent(
      parse({
        type: 'page',
        anonymousId: 'anon',
        sessionId: 's1',
        messageId: 'client-msg-1',
        context: {
          page: { url: 'https://shop.example/pricing/?utm=x#top', referrer: 'https://www.google.com/search?q=a' },
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
          country: 'DE',
        },
      }),
      opts,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.event).toMatchObject({
      projectId: 7,
      messageId: 'client-msg-1',
      name: '$pageview',
      path: '/pricing',
      referrer: 'google.com',
      country: 'DE',
      device: 'mobile',
      os: 'iOS',
      browser: 'Safari',
      ts: now,
    });
  });

  it('generates a message id when the client does not send one', () => {
    const r = enrichEvent(parse({ event: 'x', userId: 'u' }), opts);
    expect(r.ok && r.event.messageId).toBe('generated-id-1');
  });

  it('prefers userId over anonymousId and records the alias on identify', () => {
    const r = enrichEvent(parse({ type: 'identify', userId: 'user-9', anonymousId: 'anon-9' }), opts);
    expect(r.ok && r.event.distinctId).toBe('user-9');
    expect(r.ok && r.event.properties.$anonymous_id).toBe('anon-9');
  });

  it('clamps small clock skew and rejects far-future or ancient timestamps', () => {
    const skew = enrichEvent(parse({ event: 'x', userId: 'u', timestamp: now + 60_000 }), opts);
    expect(skew.ok && skew.event.ts).toBe(now);
    expect(enrichEvent(parse({ event: 'x', userId: 'u', timestamp: now + 3_600_000 }), opts).ok).toBe(false);
    expect(enrichEvent(parse({ event: 'x', userId: 'u', timestamp: now - LIMITS.maxPastMs - 1 }), opts).ok).toBe(false);
  });

  it('accepts ISO timestamps', () => {
    const r = enrichEvent(parse({ event: 'x', userId: 'u', timestamp: '2026-06-01T11:00:00.000Z' }), opts);
    expect(r.ok && r.event.ts).toBe(Date.UTC(2026, 5, 1, 11));
  });
});
