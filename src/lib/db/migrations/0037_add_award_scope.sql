-- 奖状分级：新增「范围」字段，并将「获奖等级」设为必填（幂等）
-- 范围（可选）：亚洲级/世界级、国家级、省级、校级、其他
-- 获奖等级（必填）：一等奖、二等奖、三等奖、其他
-- 历史数据中为空的获奖等级统一回填为「其他」，再补齐 NOT NULL 约束。

ALTER TABLE award_certificate
  ADD COLUMN IF NOT EXISTS award_scope varchar(120);

UPDATE award_certificate
SET award_level = '其他',
    updated_at = now()
WHERE award_level IS NULL OR btrim(award_level) = '';

ALTER TABLE award_certificate
  ALTER COLUMN award_level SET DEFAULT '其他',
  ALTER COLUMN award_level SET NOT NULL;
