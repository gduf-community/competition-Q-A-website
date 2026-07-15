-- 社团模块（幂等）
-- 社团基础信息继续由 src/lib/data/clubs.ts 静态配置提供，不迁入数据库。
-- 数据库仅保存：社团管理员绑定、社团内容、社团联系方式、内容操作日志。
-- club_slug 与 clubs.ts 中固定配置保持一致，禁止新增/修改/删除。

DO $$ BEGIN
  CREATE TYPE club_content_type AS ENUM (
    'recruitment', 'activity', 'announcement', 'event_summary'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE club_content_status AS ENUM (
    'draft', 'pending_review', 'published', 'rejected', 'archived', 'offline'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE club_contact_type AS ENUM (
    'advisor', 'student_lead', 'email', 'wechat', 'qq_group'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 社团管理员绑定表：关联用户与固定社团 slug。
CREATE TABLE IF NOT EXISTS club_admin (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 对应 src/lib/data/clubs.ts 中固定 slug，不引用独立的 club 表
  club_slug   VARCHAR(128) NOT NULL,
  user_id     UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  granted_by  UUID REFERENCES "user"(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS club_admin_unique_active_idx
  ON club_admin(club_slug, user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS club_admin_user_idx ON club_admin(user_id);
CREATE INDEX IF NOT EXISTS club_admin_slug_idx ON club_admin(club_slug);
CREATE INDEX IF NOT EXISTS club_admin_user_revoked_idx
  ON club_admin(user_id, revoked_at)
  WHERE revoked_at IS NULL;

-- 社团内容表：统一存储招新推文、活动宣发、社团公告、活动总结四类内容。
CREATE TABLE IF NOT EXISTS club_content (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_slug             VARCHAR(128) NOT NULL,
  author_id             UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  content_type          club_content_type NOT NULL,
  title                 VARCHAR(300) NOT NULL,
  content               TEXT NOT NULL DEFAULT '',
  content_storage_key   VARCHAR(512),
  cover_image           TEXT,
  cover_images_json     JSONB NOT NULL DEFAULT '[]'::jsonb,
  status                club_content_status NOT NULL DEFAULT 'draft',
  -- 招新推文专属字段
  recruitment_start_at  TIMESTAMPTZ,
  recruitment_end_at    TIMESTAMPTZ,
  registration_url      TEXT,
  -- 活动宣发专属字段
  event_start_at        TIMESTAMPTZ,
  event_end_at          TIMESTAMPTZ,
  event_location        VARCHAR(255),
  -- 时间字段约束
  CONSTRAINT club_content_recruitment_time_check CHECK (
    recruitment_start_at IS NULL OR recruitment_end_at IS NULL
    OR recruitment_start_at <= recruitment_end_at
  ),
  CONSTRAINT club_content_event_time_check CHECK (
    event_start_at IS NULL OR event_end_at IS NULL
    OR event_start_at <= event_end_at
  ),
  -- 审核相关
  reviewer_id     UUID REFERENCES "user"(id) ON DELETE SET NULL,
  review_comment  TEXT,
  reviewed_at     TIMESTAMPTZ,
  published_at    TIMESTAMPTZ,
  archived_at     TIMESTAMPTZ,
  -- 审计字段
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS club_content_club_type_idx
  ON club_content(club_slug, content_type);
CREATE INDEX IF NOT EXISTS club_content_status_idx
  ON club_content(status);
CREATE INDEX IF NOT EXISTS club_content_club_status_idx
  ON club_content(club_slug, status);
CREATE INDEX IF NOT EXISTS club_content_author_idx
  ON club_content(author_id);
CREATE INDEX IF NOT EXISTS club_content_published_idx
  ON club_content(status, published_at DESC);
-- 前台查询某社团已发布内容按时间排序（部分索引）
CREATE INDEX IF NOT EXISTS club_content_club_status_pub_idx
  ON club_content(club_slug, status, published_at DESC)
  WHERE status = 'published';
-- 后台按内容类型+状态筛选
CREATE INDEX IF NOT EXISTS club_content_type_status_idx
  ON club_content(content_type, status);

-- 社团联系方式表：可维护的动态联系方式，与 clubs.ts 静态配置在前端合并展示。
CREATE TABLE IF NOT EXISTS club_contact (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_slug     VARCHAR(128) NOT NULL,
  contact_type  club_contact_type NOT NULL,
  label         VARCHAR(120),
  value         VARCHAR(300) NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS club_contact_club_idx ON club_contact(club_slug);

-- 内容操作日志：所有写操作均需记录，供审计与争议追溯使用。
-- operator_id 使用 ON DELETE SET NULL + operator_name 快照，确保删除用户后审计证据不丢失。
CREATE TABLE IF NOT EXISTS club_content_logs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id    UUID REFERENCES club_content(id) ON DELETE SET NULL,
  operator_id   UUID REFERENCES "user"(id) ON DELETE SET NULL,
  operator_name VARCHAR(120),
  action        VARCHAR(64) NOT NULL,
  old_status    VARCHAR(64),
  new_status    VARCHAR(64),
  description   TEXT,
  ip_address    VARCHAR(45),
  user_agent    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS club_content_logs_content_idx
  ON club_content_logs(content_id);
CREATE INDEX IF NOT EXISTS club_content_logs_operator_idx
  ON club_content_logs(operator_id);

-- 回滚（手动执行，逆序）：
-- DROP INDEX IF EXISTS club_content_logs_operator_idx;
-- DROP INDEX IF EXISTS club_content_logs_content_idx;
-- DROP TABLE IF EXISTS club_content_logs;
-- DROP INDEX IF EXISTS club_contact_club_idx;
-- DROP TABLE IF EXISTS club_contact;
-- DROP INDEX IF EXISTS club_content_type_status_idx;
-- DROP INDEX IF EXISTS club_content_club_status_pub_idx;
-- DROP INDEX IF EXISTS club_content_published_idx;
-- DROP INDEX IF EXISTS club_content_author_idx;
-- DROP INDEX IF EXISTS club_content_club_status_idx;
-- DROP INDEX IF EXISTS club_content_status_idx;
-- DROP INDEX IF EXISTS club_content_club_type_idx;
-- DROP TABLE IF EXISTS club_content;
-- DROP INDEX IF EXISTS club_admin_user_revoked_idx;
-- DROP INDEX IF EXISTS club_admin_slug_idx;
-- DROP INDEX IF EXISTS club_admin_user_idx;
-- DROP INDEX IF EXISTS club_admin_unique_active_idx;
-- DROP TABLE IF EXISTS club_admin;
-- DROP TYPE IF EXISTS club_contact_type;
-- DROP TYPE IF EXISTS club_content_status;
-- DROP TYPE IF EXISTS club_content_type;
