DO $$
BEGIN
  CREATE TYPE competition_recognition AS ENUM (
    'school_listed',
    'national_listed',
    'unlisted'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS competition_year integer NOT NULL DEFAULT 2026,
  ADD COLUMN IF NOT EXISTS recognition competition_recognition NOT NULL DEFAULT 'unlisted';

UPDATE competition
SET competition_year = 2026
WHERE competition_year IS NULL;
