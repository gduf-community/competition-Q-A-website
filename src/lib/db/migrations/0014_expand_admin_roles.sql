DO $$
BEGIN
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'business_admin';
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'analytics_viewer';
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'temporary_admin';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE role_assignment
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

UPDATE role_assignment
SET role = 'business_admin'
WHERE role = 'content_editor'
  AND revoked_at IS NULL;
