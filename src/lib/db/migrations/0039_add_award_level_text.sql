-- 奖状分级：新增「获奖等级展示文案」字段（选填，用于展示，覆盖「范围+等级」组合结果）
-- 留空时前端回退到范围+等级组合（「其他」视为空、保留「级」字）后的文本。

ALTER TABLE award_certificate
  ADD COLUMN IF NOT EXISTS award_level_text varchar(120);

-- 只拆分有明确范围前缀的历史值；原文先保存，未知奖级保留为结构化原值，
-- 不将金银铜奖折算为一二三等奖。scope 改变后重放不再命中，不改审核信息。
UPDATE award_certificate
SET award_level_text = COALESCE(award_level_text, award_level),
    award_scope = substring(btrim(award_level) FROM '^(亚洲级|世界级|国家级|省级|校级)'),
    award_level = btrim(regexp_replace(btrim(award_level), '^(亚洲级|世界级|国家级|省级|校级)[[:space:]]*', ''))
WHERE award_scope = '其他'
  AND btrim(award_level) ~ '^(亚洲级|世界级|国家级|省级|校级)[[:space:]]*[^[:space:]]';
