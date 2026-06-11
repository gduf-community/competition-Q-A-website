-- 后台模糊搜索基础设施（幂等）
-- 1. 启用 pg_trgm 扩展
-- 2. 添加 GIN trigram 索引
-- 3. 创建搜索日志表

-- =====================================================
-- 1. pg_trgm 扩展
-- =====================================================
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- =====================================================
-- 2. 用户表 trigram 索引
-- =====================================================
CREATE INDEX IF NOT EXISTS idx_users_name_trgm
  ON "user" USING gin (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_users_email_trgm
  ON "user" USING gin (email gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_users_phone_trgm
  ON "user" USING gin (phone gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_users_student_no_trgm
  ON "user" USING gin (student_no gin_trgm_ops);

-- 邮箱精确查询索引
CREATE INDEX IF NOT EXISTS idx_users_email_lower
  ON "user" (lower(email));

-- =====================================================
-- 3. 问题表 trigram 索引
-- =====================================================
CREATE INDEX IF NOT EXISTS idx_questions_title_trgm
  ON question USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_questions_body_trgm
  ON question USING gin (body gin_trgm_ops);

-- =====================================================
-- 4. 公告表 trigram 索引
-- =====================================================
CREATE INDEX IF NOT EXISTS idx_notices_title_trgm
  ON competition_notice USING gin (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_notices_content_trgm
  ON competition_notice USING gin (content gin_trgm_ops);

-- =====================================================
-- 5. 事件日志表 trigram 索引
-- =====================================================
CREATE INDEX IF NOT EXISTS idx_event_logs_event_type_trgm
  ON event_log USING gin (event_type gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_event_logs_target_type_trgm
  ON event_log USING gin (target_type gin_trgm_ops);

-- =====================================================
-- 6. 访问日志表 trigram 索引
-- =====================================================
CREATE INDEX IF NOT EXISTS idx_access_log_ip_trgm
  ON access_log USING gin (ip gin_trgm_ops);

-- =====================================================
-- 7. 搜索日志表
-- =====================================================
CREATE TABLE IF NOT EXISTS admin_search_log (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id   uuid NOT NULL REFERENCES "user"(id) ON DELETE SET NULL,
  target          varchar(64) NOT NULL,
  keyword_type    varchar(32),
  keyword_masked  text,
  keyword_hash    varchar(128),
  filters         jsonb DEFAULT '{}'::jsonb,
  result_count    integer NOT NULL DEFAULT 0,
  search_mode     varchar(32),
  risk_level      varchar(16) NOT NULL DEFAULT 'low',
  ip              varchar(64),
  user_agent      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_search_log_admin_user
  ON admin_search_log(admin_user_id);

CREATE INDEX IF NOT EXISTS idx_admin_search_log_created
  ON admin_search_log(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_search_log_target
  ON admin_search_log(target);

CREATE INDEX IF NOT EXISTS idx_admin_search_log_keyword_hash
  ON admin_search_log(keyword_hash);
