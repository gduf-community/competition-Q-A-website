DO $$
BEGIN
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'security_admin';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
