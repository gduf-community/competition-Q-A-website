-- 竞赛指导老师必填开关字段（幂等）

ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS advisors_required boolean;

UPDATE competition
SET advisors_required = false
WHERE advisors_required IS NULL;

ALTER TABLE competition
  ALTER COLUMN advisors_required SET DEFAULT false,
  ALTER COLUMN advisors_required SET NOT NULL;

ALTER TABLE registration_form
  ADD COLUMN IF NOT EXISTS advisors_required boolean;

UPDATE registration_form
SET advisors_required = false
WHERE advisors_required IS NULL;

ALTER TABLE registration_form
  ALTER COLUMN advisors_required SET DEFAULT false,
  ALTER COLUMN advisors_required SET NOT NULL;
