import { envBool, envInt, envString } from '@driftline/node-kit';

export function loadConfig() {
  const sessionSecret = envString('SESSION_SECRET', 'dev-only-session-secret-change-me-please-32+chars');
  if (process.env.NODE_ENV === 'production' && sessionSecret.startsWith('dev-only')) {
    console.warn('[api] SESSION_SECRET is not set; using the development default');
  }
  return {
    port: envInt('API_PORT', 8401),
    host: envString('API_HOST', '0.0.0.0'),
    metricsPort: envInt('API_METRICS_PORT', 9402),
    sessionSecret,
    cookieSecure: envBool('COOKIE_SECURE', false),
    sessionTtlDays: envInt('SESSION_TTL_DAYS', 7),
    cacheTtlSeconds: envInt('API_CACHE_TTL_SECONDS', 10),
    /** Metrics endpoints the system-health page scrapes. */
    scrapeTargets: {
      ingest: envString('INGEST_METRICS_URL', 'http://localhost:9400/metrics'),
      processor: envString('PROCESSOR_METRICS_URL', 'http://localhost:9401/metrics'),
      alerts: envString('ALERTS_METRICS_URL', 'http://localhost:9403/metrics'),
    },
    healthSampleMs: envInt('HEALTH_SAMPLE_MS', 5000),
  };
}

export type ApiConfig = ReturnType<typeof loadConfig>;
