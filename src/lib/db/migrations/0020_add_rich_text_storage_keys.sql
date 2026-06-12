ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS description_storage_key varchar(512);

ALTER TABLE competition_notice
  ADD COLUMN IF NOT EXISTS content_storage_key varchar(512);

ALTER TABLE experience_post
  ADD COLUMN IF NOT EXISTS content_storage_key varchar(512);

CREATE INDEX IF NOT EXISTS idx_competition_description_trgm
  ON competition USING gin (description gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_experience_post_content_trgm
  ON experience_post USING gin (content gin_trgm_ops);
