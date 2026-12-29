import { envInt, envString } from '@driftline/node-kit';

export function loadConfig() {
  return {
    port: envInt('INGEST_PORT', 8400),
    host: envString('INGEST_HOST', '0.0.0.0'),
    metricsPort: envInt('INGEST_METRICS_PORT', 9400),
    /** Token bucket per project: sustained events/sec and burst size. */
    rateLimitPerSec: envInt('INGEST_RATE_LIMIT_PER_SEC', 5_000),
    rateLimitBurst: envInt('INGEST_RATE_LIMIT_BURST', 20_000),
    /** Per-IP request cap (pre-auth), mostly against key brute forcing. */
    requestsPerMinutePerIp: envInt('INGEST_REQUESTS_PER_MIN_PER_IP', 6_000),
    /** Shed load when the consumer group falls this far behind... */
    lagHighWatermark: envInt('INGEST_LAG_HIGH_WATERMARK', 250_000),
    /** ...and accept again once it has drained below this (hysteresis). */
    lagLowWatermark: envInt('INGEST_LAG_LOW_WATERMARK', 100_000),
    /** Shed load when Redis memory crosses this fraction of maxmemory. */
    memoryHighRatio: Number(envString('INGEST_MEMORY_HIGH_RATIO', '0.85')),
    maxInFlight: envInt('INGEST_MAX_IN_FLIGHT', 256),
    apiKeyCacheTtlMs: envInt('INGEST_API_KEY_CACHE_TTL_MS', 30_000),
  };
}

export type IngestConfig = ReturnType<typeof loadConfig>;
