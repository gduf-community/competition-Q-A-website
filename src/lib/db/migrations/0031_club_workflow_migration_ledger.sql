-- Operational ledger for the explicitly invoked workflow migration, not an automatic data backfill.
CREATE TABLE IF NOT EXISTS club_workflow_migration (
  content_id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  old_status varchar(64) NOT NULL CHECK (old_status IN ('pending_review', 'rejected')),
  old_revision integer NOT NULL,
  new_revision integer NOT NULL,
  before_hash varchar(64) NOT NULL,
  after_hash varchar(64) NOT NULL,
  immutable_hash varchar(64) NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  rolled_back_at timestamptz
);
CREATE INDEX IF NOT EXISTS club_workflow_migration_run_idx ON club_workflow_migration(run_id);
