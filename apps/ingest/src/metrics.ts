import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

export function createIngestMetrics(registry: Registry) {
  return {
    events: new Counter({
      name: 'dl_ingest_events_total',
      help: 'Events received by the ingest endpoint, by outcome',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    requests: new Counter({
      name: 'dl_ingest_requests_total',
      help: 'Batch requests by HTTP status',
      labelNames: ['status'] as const,
      registers: [registry],
    }),
    rateLimited: new Counter({
      name: 'dl_ingest_rate_limited_total',
      help: 'Batches rejected by the per-project token bucket',
      registers: [registry],
    }),
    shed: new Counter({
      name: 'dl_ingest_backpressure_total',
      help: 'Batches rejected with 503 because of backpressure',
      labelNames: ['reason'] as const,
      registers: [registry],
    }),
    batchDuration: new Histogram({
      name: 'dl_ingest_batch_duration_seconds',
      help: 'Time to validate, enrich and append a batch to the stream',
      buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
      registers: [registry],
    }),
    batchSize: new Histogram({
      name: 'dl_ingest_batch_events',
      help: 'Events per accepted batch',
      buckets: [1, 5, 10, 25, 50, 100, 250, 500],
      registers: [registry],
    }),
    inFlight: new Gauge({ name: 'dl_ingest_in_flight', help: 'Batches being processed', registers: [registry] }),
    lag: new Gauge({
      name: 'dl_ingest_observed_consumer_lag',
      help: 'Consumer-group lag as last seen by the backpressure monitor',
      registers: [registry],
    }),
  };
}

export type IngestMetrics = ReturnType<typeof createIngestMetrics>;
