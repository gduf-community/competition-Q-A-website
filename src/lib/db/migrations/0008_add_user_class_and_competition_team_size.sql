-- 注册信息补齐与队伍人数上限字段（幂等）

ALTER TABLE "user"
  ADD COLUMN IF NOT EXISTS class_name varchar(120);

ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS max_team_size integer;

UPDATE competition
SET max_team_size = CASE
  WHEN registration_mode IN ('team', 'both') THEN 5
  ELSE 1
END
WHERE max_team_size IS NULL;

ALTER TABLE competition
  ALTER COLUMN max_team_size SET DEFAULT 1,
  ALTER COLUMN max_team_size SET NOT NULL;
