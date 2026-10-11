-- Compatibility schema only. Historical statuses are migrated explicitly by the release runner.
ALTER TABLE club_content ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1;
ALTER TABLE club_content ADD COLUMN IF NOT EXISTS creation_hash varchar(64);
ALTER TABLE club_content_logs ADD COLUMN IF NOT EXISTS old_revision integer;
ALTER TABLE club_content_logs ADD COLUMN IF NOT EXISTS new_revision integer;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='club_content'::regclass AND conname='club_content_revision_positive') THEN
    ALTER TABLE club_content ADD CONSTRAINT club_content_revision_positive CHECK (revision > 0);
  END IF;
END $$;
