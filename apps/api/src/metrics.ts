import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

export function createApiMetrics(registry: Registry) {
  return {
    http: new Histogram({
      name: 'dl_api_request_duration_seconds',
      help: 'HTTP request latency by route',
      labelNames: ['method', 'route', 'status'] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [registry],
    }),
    query: new Histogram({
      name: 'dl_api_query_duration_seconds',
      help: 'Analytics query latency (database time) by query',
      labelNames: ['query'] as const,
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [registry],
    }),
    cache: new Counter({
      name: 'dl_api_cache_total',
      help: 'Analytics response cache lookups',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    sseClients: new Gauge({ name: 'dl_api_sse_clients', help: 'Connected SSE clients', registers: [registry] }),
    sseMessages: new Counter({
      name: 'dl_api_sse_messages_total',
      help: 'SSE messages written',
      labelNames: ['event'] as const,
      registers: [registry],
    }),
  };
}

export type ApiMetrics = ReturnType<typeof createApiMetrics>;
