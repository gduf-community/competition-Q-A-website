CREATE TABLE IF NOT EXISTS security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source varchar(64) NOT NULL,
  event_type varchar(120) NOT NULL,
  severity varchar(16) NOT NULL DEFAULT 'info',
  ip varchar(128),
  user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  method varchar(12),
  path varchar(255),
  status integer,
  user_agent text,
  request_id varchar(80),
  origin varchar(255),
  referer varchar(255),
  rule_id varchar(120),
  rule_message text,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  raw_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  alert_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_events_event_type_created_idx
  ON security_events(event_type, created_at);

CREATE INDEX IF NOT EXISTS security_events_severity_created_idx
  ON security_events(severity, created_at);

CREATE INDEX IF NOT EXISTS security_events_source_created_idx
  ON security_events(source, created_at);

CREATE INDEX IF NOT EXISTS security_events_ip_created_idx
  ON security_events(ip, created_at);

CREATE INDEX IF NOT EXISTS security_events_user_created_idx
  ON security_events(user_id, created_at);

CREATE TABLE IF NOT EXISTS security_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_type varchar(120) NOT NULL,
  severity varchar(16) NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'new',
  rule_id varchar(120) NOT NULL,
  target_type varchar(64) NOT NULL,
  target_value varchar(255) NOT NULL,
  summary text NOT NULL,
  suggested_action varchar(120),
  event_count integer NOT NULL DEFAULT 0,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  fingerprint varchar(255) NOT NULL,
  acknowledged_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  resolved_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS security_alerts_fingerprint_unique
  ON security_alerts(fingerprint);

CREATE INDEX IF NOT EXISTS security_alerts_status_severity_idx
  ON security_alerts(status, severity);

CREATE INDEX IF NOT EXISTS security_alerts_target_idx
  ON security_alerts(target_type, target_value);

CREATE INDEX IF NOT EXISTS security_alerts_rule_id_idx
  ON security_alerts(rule_id);

CREATE INDEX IF NOT EXISTS security_alerts_created_at_idx
  ON security_alerts(created_at);

CREATE TABLE IF NOT EXISTS security_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type varchar(120) NOT NULL,
  target_type varchar(64) NOT NULL,
  target_value varchar(255) NOT NULL,
  source_alert_id uuid REFERENCES security_alerts(id) ON DELETE SET NULL,
  reason text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'pending',
  ttl_seconds integer,
  expires_at timestamptz,
  created_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  approved_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  executed_at timestamptz,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_actions_status_created_idx
  ON security_actions(status, created_at);

CREATE INDEX IF NOT EXISTS security_actions_target_idx
  ON security_actions(target_type, target_value);

CREATE INDEX IF NOT EXISTS security_actions_source_alert_idx
  ON security_actions(source_alert_id);

CREATE TABLE IF NOT EXISTS security_action_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_id uuid NOT NULL REFERENCES security_actions(id) ON DELETE CASCADE,
  executor varchar(64) NOT NULL,
  status varchar(16) NOT NULL,
  detail text,
  raw_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_action_receipts_action_observed_idx
  ON security_action_receipts(action_id, observed_at);
