-- 奖状分级：新增「获奖等级展示文案」字段（选填，用于展示，覆盖「范围+等级」组合结果）
-- 留空时前端回退到范围+等级组合（「其他」视为空、保留「级」字）后的文本。

ALTER TABLE award_certificate
  ADD COLUMN IF NOT EXISTS award_level_text varchar(120);
