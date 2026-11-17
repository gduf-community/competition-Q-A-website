-- 奖状分级：将「范围」也设为必填（幂等）
-- 范围：亚洲级/世界级、国家级、省级、校级、其他
-- 历史数据中为空的范围统一回填为「其他」，再补齐 NOT NULL 约束。

UPDATE award_certificate
SET award_scope = '其他',
    updated_at = now()
WHERE award_scope IS NULL OR btrim(award_scope) = '';

ALTER TABLE award_certificate
  ALTER COLUMN award_scope SET DEFAULT '其他',
  ALTER COLUMN award_scope SET NOT NULL;
