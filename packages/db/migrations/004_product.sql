CREATE TABLE dashboards (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id  integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  range       text NOT NULL DEFAULT '24h',
  widgets     jsonb NOT NULL DEFAULT '[]'::jsonb,
  share_token text UNIQUE,
  created_by  bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboards_project ON dashboards (project_id);

CREATE TABLE annotations (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ts         timestamptz NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('deploy', 'incident', 'note')),
  title      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX annotations_project_ts ON annotations (project_id, ts);

CREATE TABLE alert_rules (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id        integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name              text NOT NULL,
  enabled           boolean NOT NULL DEFAULT true,
  metric            jsonb NOT NULL,
  window_minutes    integer NOT NULL CHECK (window_minutes BETWEEN 1 AND 1440),
  condition         jsonb NOT NULL,
  cooldown_minutes  integer NOT NULL DEFAULT 10,
  webhook_url       text,
  state             text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'firing')),
  last_evaluated_at timestamptz,
  last_value        double precision,
  last_triggered_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alert_rules_project ON alert_rules (project_id);

CREATE TABLE alert_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rule_id    bigint NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  project_id integer NOT NULL,
  state      text NOT NULL CHECK (state IN ('ok', 'firing')),
  value      double precision NOT NULL,
  score      double precision,
  message    text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX alert_events_project ON alert_events (project_id, created_at DESC);

CREATE TABLE notifications (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id     integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  alert_event_id bigint REFERENCES alert_events(id) ON DELETE SET NULL,
  title          text NOT NULL,
  body           text NOT NULL,
  severity       text NOT NULL CHECK (severity IN ('info', 'warning', 'critical', 'resolved')),
  read_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_project ON notifications (project_id, created_at DESC);

-- Outbox for webhook delivery: rows are claimed with FOR UPDATE SKIP LOCKED
-- and retried with exponential backoff until delivered or out of attempts.
CREATE TABLE webhook_deliveries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alert_event_id  bigint NOT NULL REFERENCES alert_events(id) ON DELETE CASCADE,
  url             text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  max_attempts    integer NOT NULL DEFAULT 6,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  last_status     integer,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';
