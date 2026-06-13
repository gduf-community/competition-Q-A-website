DO $$
BEGIN
  ALTER TYPE competition_status ADD VALUE IF NOT EXISTS 'previous_recording';
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
