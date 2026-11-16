-- 名人堂成员唯一化（API #188 A1，幂等）
-- 0038 允许历史数据暂时重复；本文件在建立唯一索引前再次只读检测。
-- 发现重复 user_id 时整个文件失败回滚（P0001），不自动合并/删除任何成员。
-- MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS 只跳过重复对象类错误，不能跳过本检查。

DO $$
DECLARE
  duplicate_groups integer;
BEGIN
  SELECT count(*) INTO duplicate_groups
  FROM (
    SELECT user_id
    FROM hall_of_fame_entry
    GROUP BY user_id
    HAVING count(*) > 1
  ) duplicates;

  IF duplicate_groups > 0 THEN
    RAISE EXCEPTION
      'hall_of_fame_entry has % duplicate user_id group(s); resolve manually before 0039',
      duplicate_groups
      USING ERRCODE = 'P0001';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS hall_of_fame_entry_user_unique
  ON hall_of_fame_entry(user_id);
