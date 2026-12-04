ALTER TABLE security_events ADD COLUMN IF NOT EXISTS rule_processed_at timestamptz;
ALTER TABLE security_actions ADD COLUMN IF NOT EXISTS rule_processed_at timestamptz;
-- Historical rows outside the rule windows cannot produce a new alert and must not delay live work.
UPDATE security_events SET rule_processed_at = clock_timestamp()
  WHERE rule_processed_at IS NULL AND created_at < clock_timestamp() - interval '10 minutes';
UPDATE security_actions SET rule_processed_at = clock_timestamp()
  WHERE rule_processed_at IS NULL AND updated_at < clock_timestamp() - interval '30 minutes';
CREATE INDEX IF NOT EXISTS security_events_rule_pending_idx ON security_events(created_at, id) WHERE rule_processed_at IS NULL;
CREATE INDEX IF NOT EXISTS security_actions_rule_pending_idx ON security_actions(updated_at, id) WHERE rule_processed_at IS NULL;
CREATE INDEX IF NOT EXISTS security_events_user_created_idx ON security_events(user_id, created_at);
CREATE TABLE IF NOT EXISTS security_rule_target (
  key text PRIMARY KEY,
  target_type varchar(8) NOT NULL CHECK (target_type IN ('ip', 'user')),
  target_value varchar(255) NOT NULL,
  next_evaluate_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS security_rule_target_due_idx ON security_rule_target(next_evaluate_at);
