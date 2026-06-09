-- 允许通知脱离具体比赛，作为全站通知发布
ALTER TABLE competition_notice
  ALTER COLUMN competition_id DROP NOT NULL;

UPDATE competition_notice
SET delivery_scope = 'global'
WHERE competition_id IS NULL
  AND delivery_scope <> 'global';
