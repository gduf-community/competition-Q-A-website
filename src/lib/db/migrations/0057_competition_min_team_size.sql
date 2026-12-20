-- 组队报名的最少人数，按比赛配置。默认 2（队长 + 至少 1 名成员），
-- 允许单人成队的比赛可设为 1。必须满足 1 <= min_team_size <= max_team_size。
ALTER TABLE competition ADD COLUMN IF NOT EXISTS min_team_size integer NOT NULL DEFAULT 2;
