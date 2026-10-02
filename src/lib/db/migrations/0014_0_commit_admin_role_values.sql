-- 冷启动修复：0014_expand_admin_roles.sql 在同一事务内新增并使用枚举值。
-- PostgreSQL 要求先提交新增值；按完整文件名排序，此文件先于原 0014 执行。
-- 保留历史 SQL，已升级数据库重放本文件仅执行 IF NOT EXISTS。
DO $$
BEGIN
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'business_admin';
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'analytics_viewer';
  ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'temporary_admin';
END $$;
