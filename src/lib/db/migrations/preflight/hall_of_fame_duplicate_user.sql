-- 只读预检：重复的 hall_of_fame_entry.user_id。
-- 可在 0038 之前执行；0039 建唯一索引前必须为空。
-- 只输出内部 UUID/计数，不含姓名、邮箱、学号等个人信息。

SELECT
  user_id,
  count(*) AS entry_count,
  array_agg(id ORDER BY created_at, id) AS entry_ids
FROM hall_of_fame_entry
GROUP BY user_id
HAVING count(*) > 1
ORDER BY entry_count DESC, user_id;
