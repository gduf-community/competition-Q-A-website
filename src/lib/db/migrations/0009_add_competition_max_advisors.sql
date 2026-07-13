-- 竞赛指导老师数量上限字段（幂等）

ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS max_advisors integer;

UPDATE competition
SET max_advisors = 2
WHERE max_advisors IS NULL;

ALTER TABLE competition
  ALTER COLUMN max_advisors SET DEFAULT 2,
  ALTER COLUMN max_advisors SET NOT NULL;

ALTER TABLE registration_form
  ADD COLUMN IF NOT EXISTS max_advisors integer;

UPDATE registration_form
SET max_advisors = 2
WHERE max_advisors IS NULL;

ALTER TABLE registration_form
  ALTER COLUMN max_advisors SET DEFAULT 2,
  ALTER COLUMN max_advisors SET NOT NULL;
