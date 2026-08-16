-- 社团管理员权限泛化：第二步。
-- 本文件在独立事务中执行，可使用 0027 中新增的 'club' / 'club_admin' 枚举值。

-- 先建唯一索引，供下方 INSERT ... ON CONFLICT DO NOTHING 判断冲突。
CREATE UNIQUE INDEX IF NOT EXISTS role_assignment_user_role_club_unique
  ON role_assignment(user_id, role, club_slug)
  WHERE scope_type = 'club' AND revoked_at IS NULL;

-- 把 club_admin 表中仍有效的绑定迁移到 role_assignment，随后删除 club_admin 表。
-- 幂等：若 club_admin 已被删除（重复执行时）则跳过。
DO $$
BEGIN
  IF to_regclass('public.club_admin') IS NOT NULL THEN
    INSERT INTO role_assignment (user_id, role, scope_type, club_slug, granted_by, created_at)
    SELECT user_id, 'club_admin', 'club', club_slug, granted_by, created_at
    FROM club_admin
    WHERE revoked_at IS NULL
    ON CONFLICT DO NOTHING;

    DROP TABLE club_admin;
  END IF;
END $$;
