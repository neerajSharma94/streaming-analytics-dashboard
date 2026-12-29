import type { Redis } from '@driftline/node-kit';

/**
 * Distributed token bucket, evaluated atomically in Redis so every ingest
 * instance shares one budget per project. The cost of a request is the number
 * of events in it, not 1: a 500-event batch spends 500 tokens.
 * Uses Redis TIME so instance clock skew can't mint tokens.
 */
const TOKEN_BUCKET = `
local cap = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local b = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(b[1])
local ts = tonumber(b[2])
if tokens == nil then tokens = cap; ts = now end
tokens = math.min(cap, tokens + math.max(0, now - ts) * rate / 1000)
local allowed = 0
local retry = 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry = math.ceil((cost - tokens) * 1000 / rate)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(cap * 1000 / rate) + 1000)
return {allowed, math.floor(tokens), retry}
`;

export interface RateDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
}

export class TokenBucket {
  constructor(
    private redis: Redis,
    private capacity: number,
    private refillPerSec: number,
  ) {
    redis.defineCommand('dlTokenBucket', { numberOfKeys: 1, lua: TOKEN_BUCKET });
  }

  get limit(): number {
    return this.capacity;
  }

  async take(projectId: number, cost: number): Promise<RateDecision> {
    const cmd = (this.redis as unknown as Record<string, (...a: unknown[]) => Promise<[number, number, number]>>)
      .dlTokenBucket!;
    const [allowed, remaining, retry] = await cmd.call(
      this.redis,
      `dl:rl:${projectId}`,
      this.capacity,
      this.refillPerSec,
      cost,
    );
    return { allowed: allowed === 1, remaining, retryAfterMs: retry };
  }
}
