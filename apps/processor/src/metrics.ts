import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

export function createProcessorMetrics(registry: Registry) {
  return {
    events: new Counter({
      name: 'dl_processor_events_total',
      help: 'Stream entries handled, by outcome',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    batches: new Counter({
      name: 'dl_processor_batches_total',
      help: 'Batches handled, by outcome',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    reclaimed: new Counter({
      name: 'dl_processor_reclaimed_total',
      help: 'Pending entries reclaimed from idle consumers via XAUTOCLAIM',
      registers: [registry],
    }),
    batchDuration: new Histogram({
      name: 'dl_processor_batch_duration_seconds',
      help: 'Time to write one batch to TimescaleDB (including the sessions rollup)',
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [registry],
    }),
    endToEnd: new Histogram({
      name: 'dl_processor_end_to_end_seconds',
      help: 'From ingest acceptance to committed row (receivedAt → commit)',
      buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
      registers: [registry],
    }),
    lag: new Gauge({ name: 'dl_stream_lag', help: 'Entries not yet delivered to the consumer group', registers: [registry] }),
    pending: new Gauge({ name: 'dl_stream_pending', help: 'Entries delivered but not yet acknowledged', registers: [registry] }),
    length: new Gauge({ name: 'dl_stream_length', help: 'Entries currently stored in the stream', registers: [registry] }),
    dlq: new Gauge({ name: 'dl_dlq_length', help: 'Entries in the dead-letter stream', registers: [registry] }),
  };
}

export type ProcessorMetrics = ReturnType<typeof createProcessorMetrics>;
