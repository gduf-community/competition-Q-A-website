ALTER TABLE registration ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES competition_team(id) ON DELETE RESTRICT;
ALTER TABLE registration ADD COLUMN IF NOT EXISTS team_version integer;
ALTER TABLE registration ADD COLUMN IF NOT EXISTS membership_source varchar(32) NOT NULL DEFAULT 'legacy_manual';
ALTER TABLE registration DROP CONSTRAINT IF EXISTS registration_verified_source_check;
ALTER TABLE registration ADD CONSTRAINT registration_verified_source_check CHECK (
  (membership_source = 'legacy_manual' AND team_id IS NULL AND team_version IS NULL) OR
  (membership_source = 'verified_team' AND apply_mode = 'team' AND team_id IS NOT NULL AND team_version IS NOT NULL AND team_version > 0));
CREATE UNIQUE INDEX IF NOT EXISTS registration_team_active_unique ON registration(team_id)
 WHERE team_id IS NOT NULL AND status IN ('draft','submitted','approved','rejected');
ALTER TABLE registration_team_member ADD COLUMN IF NOT EXISTS member_user_id uuid REFERENCES "user"(id) ON DELETE RESTRICT;
ALTER TABLE registration_team_member ADD COLUMN IF NOT EXISTS membership_id uuid REFERENCES team_membership(id) ON DELETE RESTRICT;
CREATE TABLE IF NOT EXISTS registration_command_receipt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 operation varchar(160) NOT NULL, command_key varchar(120) NOT NULL, request_hash varchar(64) NOT NULL,
 registration_no varchar(32) NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS registration_command_receipt_key_unique
 ON registration_command_receipt(actor_id,operation,command_key);
