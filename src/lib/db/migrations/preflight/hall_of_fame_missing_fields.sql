-- 只读预检：名人堂扩展字段缺口与非法组合。
-- 必须在 0038 之后执行（依赖 level/member_status/display_name/portrait_key/public_consent_at 列）。
-- 结果只用于人工补录/修复，不代表迁移失败；0039 只检测重复 user_id。

SELECT
  id,
  user_id,
  status,
  level,
  member_status,
  display_name,
  portrait_key,
  public_consent_at
FROM hall_of_fame_entry
WHERE status = 'active'
  AND (
    level IS NULL
    OR member_status IS NULL
    OR display_name IS NULL
    OR portrait_key IS NULL
    OR public_consent_at IS NULL
  )
ORDER BY display_order, id;

SELECT
  id,
  level,
  member_status,
  revision
FROM hall_of_fame_entry
WHERE (level IS NOT NULL AND (level < 1 OR level > 3))
   OR ((level IS NULL) <> (member_status IS NULL))
   OR revision < 0
ORDER BY id;
