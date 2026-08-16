-- 社团管理员权限泛化：复用 role_assignment 表，废弃 club_admin 表。
-- 第一步：扩展枚举与结构。
-- 注意：ALTER TYPE ADD VALUE 在同一事务内新增的枚举值无法被后续语句使用，
--       故把依赖新枚举值的数据迁移与删表拆到 0028 独立文件。

DO $$ BEGIN
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'club_admin';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE role_scope ADD VALUE IF NOT EXISTS 'club';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE role_assignment
  ADD COLUMN IF NOT EXISTS club_slug VARCHAR(128);

-- 同一用户、同一角色、同一社团的唯一有效绑定（与 competition 侧唯一索引并列）
CREATE UNIQUE INDEX IF NOT EXISTS role_assignment_user_role_club_unique
  ON role_assignment(user_id, role, club_slug)
  WHERE scope_type = 'club' AND revoked_at IS NULL;
