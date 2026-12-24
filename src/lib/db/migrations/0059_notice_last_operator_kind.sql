ALTER TABLE "competition_notice"
  ADD COLUMN IF NOT EXISTS "updated_by_kind" varchar(16) NOT NULL DEFAULT 'unknown';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'competition_notice_updated_by_kind_check'
  ) THEN
    ALTER TABLE "competition_notice"
      ADD CONSTRAINT "competition_notice_updated_by_kind_check"
      CHECK ("updated_by_kind" IN ('user', 'system', 'unknown'));
  END IF;
END $$;
