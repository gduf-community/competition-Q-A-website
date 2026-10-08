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

-- Do not promote legacy content_editor grants on migration replay.
-- Explicit business_admin authorization must be assigned by a maintainer.
