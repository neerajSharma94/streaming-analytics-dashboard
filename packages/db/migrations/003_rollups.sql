-- Continuous aggregates. materialized_only = false gives "real-time"
-- aggregation: materialized buckets are unioned with not-yet-materialized raw
-- rows above the watermark, so the newest minute is never missing.

CREATE MATERIALIZED VIEW events_1m
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT project_id,
       time_bucket(INTERVAL '1 minute', ts) AS bucket,
       event,
       count(*) AS events
FROM events
GROUP BY project_id, bucket, event
WITH NO DATA;

-- start_offset NULL: the policy also picks up invalidations from late or
-- backfilled data, not only the trailing window.
SELECT add_continuous_aggregate_policy('events_1m',
  start_offset => NULL,
  end_offset => INTERVAL '1 minute',
  schedule_interval => INTERVAL '30 seconds');

-- Hierarchical aggregate: hourly rollup built from the minute rollup, not raw.
CREATE MATERIALIZED VIEW events_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT project_id,
       time_bucket(INTERVAL '1 hour', bucket) AS bucket,
       event,
       sum(events)::bigint AS events
FROM events_1m
GROUP BY project_id, time_bucket(INTERVAL '1 hour', bucket), event
WITH NO DATA;

SELECT add_continuous_aggregate_policy('events_1h',
  start_offset => NULL,
  end_offset => INTERVAL '1 hour',
  schedule_interval => INTERVAL '5 minutes');

-- One hourly breakdown rollup per dimension family.
CREATE MATERIALIZED VIEW pages_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT project_id, time_bucket(INTERVAL '1 hour', ts) AS bucket, event, path, count(*) AS events
FROM events
GROUP BY project_id, bucket, event, path
WITH NO DATA;

CREATE MATERIALIZED VIEW referrers_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT project_id, time_bucket(INTERVAL '1 hour', ts) AS bucket, event, referrer, count(*) AS events
FROM events
GROUP BY project_id, bucket, event, referrer
WITH NO DATA;

CREATE MATERIALIZED VIEW audience_1h
WITH (timescaledb.continuous, timescaledb.materialized_only = false) AS
SELECT project_id, time_bucket(INTERVAL '1 hour', ts) AS bucket, event, country, device, browser, os, count(*) AS events
FROM events
GROUP BY project_id, bucket, event, country, device, browser, os
WITH NO DATA;

SELECT add_continuous_aggregate_policy(v, start_offset => NULL, end_offset => INTERVAL '1 hour', schedule_interval => INTERVAL '5 minutes')
FROM unnest(ARRAY['pages_1h', 'referrers_1h', 'audience_1h']::regclass[]) AS v;

-- Rollups outlive raw events.
SELECT add_retention_policy(v, drop_after => INTERVAL '2 years')
FROM unnest(ARRAY['events_1h', 'pages_1h', 'referrers_1h', 'audience_1h']::regclass[]) AS v;
SELECT add_retention_policy('events_1m', drop_after => INTERVAL '30 days');
