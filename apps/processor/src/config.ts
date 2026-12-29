import { hostname } from 'node:os';
import { envInt, envString } from '@driftline/node-kit';

export function loadConfig() {
  return {
    consumerName: envString('PROCESSOR_CONSUMER_NAME', `${hostname()}-${process.pid}`),
    metricsPort: envInt('PROCESSOR_METRICS_PORT', 9401),
    batchSize: envInt('PROCESSOR_BATCH_SIZE', 1000),
    blockMs: envInt('PROCESSOR_BLOCK_MS', 1000),
    /** Pending entries idle longer than this are reclaimed from their (presumably dead) consumer. */
    claimIdleMs: envInt('PROCESSOR_CLAIM_IDLE_MS', 30_000),
    claimIntervalMs: envInt('PROCESSOR_CLAIM_INTERVAL_MS', 5_000),
    /** After this many deliveries an entry is moved to the dead-letter stream. */
    maxDeliveries: envInt('PROCESSOR_MAX_DELIVERIES', 5),
    trimIntervalMs: envInt('PROCESSOR_TRIM_INTERVAL_MS', 10_000),
    dlqMaxLen: envInt('PROCESSOR_DLQ_MAX_LEN', 100_000),
  };
}

export type ProcessorConfig = ReturnType<typeof loadConfig>;
