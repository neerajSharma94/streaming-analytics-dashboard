import type { Logger } from 'pino';
import type { Pool } from '@driftline/db';
import type { Redis } from '@driftline/node-kit';
import type { AccessResolver, SessionSigner } from './auth.js';
import type { ApiConfig } from './config.js';
import type { ResponseCache } from './http.js';
import type { LiveHub } from './live/hub.js';
import type { ApiMetrics } from './metrics.js';
import type { QueryRunner } from './queries/db.js';
import type { SystemMonitor } from './system.js';

export interface ApiContext {
  config: ApiConfig;
  pool: Pool;
  redis: Redis;
  q: QueryRunner;
  access: AccessResolver;
  signer: SessionSigner;
  cache: ResponseCache;
  hub: Pick<LiveHub, 'add' | 'size'>;
  system: Pick<SystemMonitor, 'snapshot'>;
  metrics: ApiMetrics;
  log?: Logger;
}
