CREATE TABLE IF NOT EXISTS event_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  session_id varchar(128),
  event_type varchar(120) NOT NULL,
  target_type varchar(120),
  target_id varchar(120),
  source_page varchar(255),
  referrer varchar(255),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_log_event_type_created_idx
  ON event_log(event_type, created_at);

CREATE INDEX IF NOT EXISTS event_log_target_idx
  ON event_log(target_type, target_id);

CREATE INDEX IF NOT EXISTS event_log_user_created_idx
  ON event_log(user_id, created_at);

CREATE TABLE IF NOT EXISTS api_error_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id varchar(80),
  scope varchar(160) NOT NULL,
  method varchar(12),
  path varchar(255),
  user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  status_code integer,
  error_name varchar(120) NOT NULL,
  error_message text NOT NULL,
  detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_error_log_scope_created_idx
  ON api_error_log(scope, created_at);

CREATE INDEX IF NOT EXISTS api_error_log_status_created_idx
  ON api_error_log(status_code, created_at);

