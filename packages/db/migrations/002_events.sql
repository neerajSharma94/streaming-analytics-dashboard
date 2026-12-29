-- Raw events: a hypertable partitioned by event time in 1-day chunks.
CREATE TABLE events (
  ts          timestamptz NOT NULL,
  project_id  integer     NOT NULL,
  message_id  text        NOT NULL,
  event       text        NOT NULL,
  distinct_id text        NOT NULL,
  session_id  text,
  path        text,
  referrer    text,
  country     text,
  device      text        NOT NULL,
  browser     text        NOT NULL,
  os          text        NOT NULL,
  properties  jsonb       NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL
);

SELECT create_hypertable('events', by_range('ts', INTERVAL '1 day'));

-- The idempotency key. A unique index on a hypertable must contain the
-- partitioning column; ts is fixed at ingest time and travels with the stream
-- entry, so a redelivered message always carries the same (message_id, ts).
CREATE UNIQUE INDEX events_dedup ON events (project_id, message_id, ts);
CREATE INDEX events_project_event_ts ON events (project_id, event, ts DESC);
CREATE INDEX events_session ON events (project_id, session_id, ts) WHERE session_id IS NOT NULL;
CREATE INDEX events_distinct ON events (project_id, distinct_id, ts);

-- Columnar compression for chunks older than 7 days: segment by project so a
-- project's range scan touches only its own segments.
ALTER TABLE events SET (
  timescaledb.compress,
  timescaledb.compress_segmentby = 'project_id',
  timescaledb.compress_orderby = 'ts DESC, event'
);
SELECT add_compression_policy('events', compress_after => INTERVAL '7 days');
SELECT add_retention_policy('events', drop_after => INTERVAL '120 days');

-- Sessions are a rollup the processor maintains in the same transaction as the
-- raw insert, driven only by rows that were actually inserted (so redelivery
-- never double counts).
CREATE TABLE sessions (
  project_id  integer     NOT NULL,
  session_id  text        NOT NULL,
  distinct_id text        NOT NULL,
  started_at  timestamptz NOT NULL,
  ended_at    timestamptz NOT NULL,
  events      integer     NOT NULL,
  pageviews   integer     NOT NULL,
  entry_path  text,
  exit_path   text,
  referrer    text,
  country     text,
  device      text,
  browser     text,
  PRIMARY KEY (project_id, session_id)
);
CREATE INDEX sessions_started ON sessions (project_id, started_at DESC);
