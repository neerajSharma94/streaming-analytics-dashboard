import type { Interval } from './time.js';
import type { Dimension } from './alerts.js';
import type { LiveTailEvent } from './stream.js';

export interface User {
  id: number;
  email: string;
  name: string;
}

export interface Project {
  id: number;
  name: string;
  slug: string;
  timezone: string;
  createdAt: string;
  role: 'owner' | 'viewer';
}

export interface ApiKey {
  id: number;
  projectId: number;
  label: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface Series {
  name: string;
  values: number[];
}

export interface TimeseriesResponse {
  interval: Interval;
  from: number;
  to: number;
  timestamps: number[];
  series: Series[];
  /** Same metric for the immediately preceding period, aligned to `timestamps`. */
  previous?: Series[];
  source: 'events_1m' | 'events_1h' | 'raw';
}

export interface BreakdownRow {
  key: string;
  events: number;
  users: number;
}

export interface BreakdownResponse {
  dimension: Dimension | 'event';
  rows: BreakdownRow[];
  totalEvents: number;
  truncated: boolean;
}

export interface FunnelStepResult {
  event: string;
  users: number;
  /** Share of step-1 users who reached this step. */
  conversion: number;
  /** Share of the previous step who reached this step. */
  stepConversion: number;
  medianSecondsFromPrevious: number | null;
}

export interface FunnelResponse {
  windowMinutes: number;
  steps: FunnelStepResult[];
}

export interface RetentionCohort {
  start: number;
  size: number;
  /** retained[i] = users active in period i after the cohort period (i = 0 is the cohort itself). */
  retained: number[];
}

export interface RetentionResponse {
  period: 'day' | 'week';
  cohorts: RetentionCohort[];
}

export interface LiveSnapshot {
  projectId: number;
  at: number;
  /** Events per second for the last 60 seconds, oldest first. */
  perSecond: number[];
  eventsLastMinute: number;
  activeUsers5m: number;
  topEvents: { name: string; count: number }[];
}

export interface EventRow extends LiveTailEvent {
  properties: Record<string, unknown>;
  os: string;
}

export interface EventsPage {
  events: EventRow[];
  nextCursor: string | null;
}

export interface SessionTimeline {
  sessionId: string;
  distinctId: string;
  startedAt: number;
  endedAt: number;
  country: string | null;
  device: string;
  browser: string;
  os: string;
  referrer: string | null;
  events: EventRow[];
}

export interface Annotation {
  id: number;
  projectId: number;
  ts: number;
  kind: 'deploy' | 'incident' | 'note';
  title: string;
  createdAt: string;
}

export interface ServiceHealth {
  name: string;
  url: string;
  up: boolean;
  /** Replicas scraped (comma-separated metrics URLs). */
  instances?: number;
  error?: string;
}

export interface SystemHealthSample {
  at: number;
  ingestRate: number;
  processRate: number;
  lag: number;
  pending: number;
  dlq: number;
  apiP95Ms: number | null;
}

export interface SystemHealth {
  services: ServiceHealth[];
  ingest: {
    acceptedTotal: number;
    rejectedTotal: number;
    rateLimitedTotal: number;
    backpressureTotal: number;
    ratePerSec: number;
    p95BatchMs: number | null;
  };
  stream: {
    length: number;
    lag: number;
    pending: number;
    consumers: { name: string; pending: number; idleMs: number }[];
    dlqLength: number;
  };
  processor: {
    processedTotal: number;
    duplicatesTotal: number;
    deadLetteredTotal: number;
    reclaimedTotal: number;
    ratePerSec: number;
    p95BatchMs: number | null;
  };
  api: {
    p95QueryMs: number | null;
    p50QueryMs: number | null;
    sseClients: number;
  };
  history: SystemHealthSample[];
}
