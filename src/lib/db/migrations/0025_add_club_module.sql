-- 社团模块（幂等）
-- 将社团数据、社团管理员、社团内容（招新/活动/公告/往期活动）、联系方式、
-- 预留成员表与内容操作日志持久化。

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

CREATE TABLE IF NOT EXISTS club (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          VARCHAR(128) NOT NULL,
  name          VARCHAR(200) NOT NULL,
  short_name    VARCHAR(100),
  slogan        VARCHAR(300),
  description   TEXT,
  description_storage_key VARCHAR(512),
  cover_image   TEXT,
  theme_color   VARCHAR(120),
  logo_url      TEXT,
  focus_areas   JSONB NOT NULL DEFAULT '[]'::jsonb,
  join_guide    TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  display_order INTEGER NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS club_slug_unique ON club(slug);
CREATE INDEX IF NOT EXISTS club_active_order_idx ON club(is_active, display_order);

CREATE TABLE IF NOT EXISTS club_admin (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id     UUID NOT NULL REFERENCES club(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  granted_by  UUID REFERENCES "user"(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at  TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS club_admin_unique_active_idx
  ON club_admin(club_id, user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS club_admin_user_idx ON club_admin(user_id);
CREATE INDEX IF NOT EXISTS club_admin_club_idx ON club_admin(club_id);
CREATE INDEX IF NOT EXISTS club_admin_user_revoked_idx
  ON club_admin(user_id, revoked_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS club_content (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id           UUID NOT NULL REFERENCES club(id) ON DELETE CASCADE,
  author_id         UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  content_type      club_content_type NOT NULL,
  title             VARCHAR(300) NOT NULL,
  content           TEXT NOT NULL DEFAULT '',
  content_storage_key VARCHAR(512),
  cover_image       TEXT,
  cover_images_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status            club_content_status NOT NULL DEFAULT 'draft',
  recruitment_start_at  TIMESTAMPTZ,
  recruitment_end_at    TIMESTAMPTZ,
  registration_url      TEXT,
  event_start_at        TIMESTAMPTZ,
  event_end_at          TIMESTAMPTZ,
  event_location        VARCHAR(255),
  reviewer_id     UUID REFERENCES "user"(id) ON DELETE SET NULL,
  review_comment  TEXT,
  reviewed_at     TIMESTAMPTZ,
  published_at    TIMESTAMPTZ,
  archived_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT club_content_recruitment_time_check CHECK (
    recruitment_start_at IS NULL OR recruitment_end_at IS NULL
    OR recruitment_start_at <= recruitment_end_at
  ),
  CONSTRAINT club_content_event_time_check CHECK (
    event_start_at IS NULL OR event_end_at IS NULL
    OR event_start_at <= event_end_at
  )
);

CREATE INDEX IF NOT EXISTS club_content_club_type_idx ON club_content(club_id, content_type);
CREATE INDEX IF NOT EXISTS club_content_status_idx ON club_content(status);
CREATE INDEX IF NOT EXISTS club_content_club_status_idx ON club_content(club_id, status);
CREATE INDEX IF NOT EXISTS club_content_author_idx ON club_content(author_id);
CREATE INDEX IF NOT EXISTS club_content_published_idx ON club_content(status, published_at DESC);
CREATE INDEX IF NOT EXISTS club_content_club_status_pub_idx
  ON club_content(club_id, status, published_at DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS club_content_type_status_idx ON club_content(content_type, status);

CREATE TABLE IF NOT EXISTS club_contact (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id       UUID NOT NULL REFERENCES club(id) ON DELETE CASCADE,
  contact_type  club_contact_type NOT NULL,
  label         VARCHAR(120),
  value         VARCHAR(300) NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS club_contact_club_idx ON club_contact(club_id);

-- 预留：社团普通成员表，MVP 阶段暂不启用相关功能。
CREATE TABLE IF NOT EXISTS club_member (
  id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id   UUID NOT NULL REFERENCES club(id) ON DELETE CASCADE,
  user_id   UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role      VARCHAR(64) DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at   TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS club_member_unique_active_idx
  ON club_member(club_id, user_id)
  WHERE left_at IS NULL;

CREATE INDEX IF NOT EXISTS club_member_user_idx ON club_member(user_id, left_at) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS club_member_club_idx ON club_member(club_id);

-- 内容操作日志：所有写操作均需记录，供审计与争议追溯使用。
CREATE TABLE IF NOT EXISTS club_content_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  content_id  UUID REFERENCES club_content(id) ON DELETE SET NULL,
  operator_id UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  action      VARCHAR(64) NOT NULL,
  old_status  VARCHAR(64),
  new_status  VARCHAR(64),
  description TEXT,
  ip_address  VARCHAR(45),
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS club_content_logs_content_idx ON club_content_logs(content_id);
CREATE INDEX IF NOT EXISTS club_content_logs_operator_idx ON club_content_logs(operator_id);

-- 回滚（手动执行，逆序）：
-- DROP TABLE IF EXISTS club_content_logs;
-- DROP TABLE IF EXISTS club_member;
-- DROP TABLE IF EXISTS club_contact;
-- DROP TABLE IF EXISTS club_content;
-- DROP TABLE IF EXISTS club_admin;
-- DROP TABLE IF EXISTS club;
-- DROP TYPE IF EXISTS club_contact_type;
-- DROP TYPE IF EXISTS club_content_status;
-- DROP TYPE IF EXISTS club_content_type;
