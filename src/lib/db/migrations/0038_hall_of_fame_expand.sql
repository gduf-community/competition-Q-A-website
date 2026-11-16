-- 名人堂数据模型扩展（API #188 A1，幂等）
-- 仅扩展数据库结构：成员等级/身份/展示快照、履历、照片申请、不可变业务审计。
-- 本文件不建立 hall_of_fame_entry.user_id 唯一索引（见 0039），
-- 也不回填历史成员的 level/member_status/display_*/portrait_*/public_consent_at。
-- 旧 active 成员允许 level 为空，旧视图仍按其原字段展示；新三级页面切换由后续任务完成。

DO $$ BEGIN
  CREATE TYPE hall_of_fame_member_status AS ENUM ('serving', 'honorary');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE hall_of_fame_photo_request_status AS ENUM ('pending', 'approved', 'rejected', 'withdrawn');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE hall_of_fame_milestone_event_type AS ENUM ('inducted', 'promoted');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE hall_of_fame_entry
  ADD COLUMN IF NOT EXISTS level smallint,
  ADD COLUMN IF NOT EXISTS member_status hall_of_fame_member_status,
  ADD COLUMN IF NOT EXISTS display_name varchar(100),
  ADD COLUMN IF NOT EXISTS display_grade varchar(64),
  ADD COLUMN IF NOT EXISTS display_college varchar(120),
  ADD COLUMN IF NOT EXISTS display_major varchar(120),
  ADD COLUMN IF NOT EXISTS portrait_key varchar(512),
  ADD COLUMN IF NOT EXISTS portrait_thumb_key varchar(512),
  ADD COLUMN IF NOT EXISTS pending_portrait_key varchar(512),
  ADD COLUMN IF NOT EXISTS pending_portrait_thumb_key varchar(512),
  ADD COLUMN IF NOT EXISTS public_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 0;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'hall_of_fame_entry_level_check'
      AND conrelid = 'hall_of_fame_entry'::regclass
  ) THEN
    ALTER TABLE hall_of_fame_entry
      ADD CONSTRAINT hall_of_fame_entry_level_check
      CHECK (level IS NULL OR (level BETWEEN 1 AND 3));
  END IF;
END $$;

-- 旧成员 level/member_status 同时为空；新成员两者同时有值。
-- 过渡期 active 成员仍可为空等级，由旧视图继续展示。
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'hall_of_fame_entry_level_member_status_check'
      AND conrelid = 'hall_of_fame_entry'::regclass
  ) THEN
    ALTER TABLE hall_of_fame_entry
      ADD CONSTRAINT hall_of_fame_entry_level_member_status_check
      CHECK ((level IS NULL) = (member_status IS NULL));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'hall_of_fame_entry_revision_check'
      AND conrelid = 'hall_of_fame_entry'::regclass
  ) THEN
    ALTER TABLE hall_of_fame_entry
      ADD CONSTRAINT hall_of_fame_entry_revision_check
      CHECK (revision >= 0);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS hall_of_fame_milestone (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES hall_of_fame_entry(id) ON DELETE RESTRICT,
  event_type hall_of_fame_milestone_event_type NOT NULL,
  from_level smallint,
  to_level smallint NOT NULL,
  achievement_year smallint NOT NULL,
  event_year smallint NOT NULL,
  reason varchar(500) NOT NULL,
  created_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hall_of_fame_milestone_from_level_check
    CHECK (from_level IS NULL OR (from_level BETWEEN 1 AND 3)),
  CONSTRAINT hall_of_fame_milestone_to_level_check
    CHECK (to_level BETWEEN 1 AND 3),
  CONSTRAINT hall_of_fame_milestone_achievement_year_check
    CHECK (achievement_year BETWEEN 1990 AND 2100),
  CONSTRAINT hall_of_fame_milestone_event_year_check
    CHECK (event_year BETWEEN 1990 AND 2100),
  CONSTRAINT hall_of_fame_milestone_year_order_check
    CHECK (achievement_year <= event_year),
  CONSTRAINT hall_of_fame_milestone_event_shape_check
    CHECK (
      (event_type = 'inducted' AND from_level IS NULL)
      OR (event_type = 'promoted' AND from_level IS NOT NULL AND from_level <> to_level)
    )
);

-- 稳定排序：同一成员按入选/进阶年份、创建时间、ID 排序。
CREATE INDEX IF NOT EXISTS hall_of_fame_milestone_entry_order_idx
  ON hall_of_fame_milestone(entry_id, event_year, created_at, id);

CREATE TABLE IF NOT EXISTS hall_of_fame_photo_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES hall_of_fame_entry(id) ON DELETE RESTRICT,
  applicant_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
  photo_key varchar(512) NOT NULL,
  photo_thumb_key varchar(512),
  status hall_of_fame_photo_request_status NOT NULL DEFAULT 'pending',
  expected_revision integer NOT NULL,
  reviewer_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  review_comment text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hall_of_fame_photo_request_expected_revision_check
    CHECK (expected_revision >= 0)
);

CREATE INDEX IF NOT EXISTS hall_of_fame_photo_request_entry_created_idx
  ON hall_of_fame_photo_request(entry_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS hall_of_fame_photo_request_status_created_idx
  ON hall_of_fame_photo_request(status, created_at DESC);
-- 每成员最多一条 pending 申请；approved/rejected/withdrawn 不占位。
CREATE UNIQUE INDEX IF NOT EXISTS hall_of_fame_photo_request_pending_unique
  ON hall_of_fame_photo_request(entry_id)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS hall_of_fame_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid,
  entry_id uuid REFERENCES hall_of_fame_entry(id) ON DELETE SET NULL,
  -- 条目删除后仍保留归属用户快照；不设外键，避免用户删除时改写审计。
  entry_user_id uuid NOT NULL,
  action varchar(64) NOT NULL,
  before jsonb,
  after jsonb,
  photo_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hall_of_fame_audit_log_entry_created_idx
  ON hall_of_fame_audit_log(entry_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS hall_of_fame_audit_log_entry_user_created_idx
  ON hall_of_fame_audit_log(entry_user_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS hall_of_fame_audit_log_created_idx
  ON hall_of_fame_audit_log(created_at DESC);

-- 审计不可变：只放行 entry_id 因外键 SET NULL 产生的系统置空；
-- 该置空不修改其他列，保证业务字段只追加、不改写。
CREATE OR REPLACE FUNCTION hall_of_fame_audit_log_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND pg_trigger_depth() > 1
     AND OLD.entry_id IS NOT NULL
     AND NEW.entry_id IS NULL
     AND (to_jsonb(NEW) - 'entry_id') = (to_jsonb(OLD) - 'entry_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'hall_of_fame_audit_log is append-only'
    USING ERRCODE = 'P0001';
END;
$$;

DROP TRIGGER IF EXISTS hall_of_fame_audit_log_immutable ON hall_of_fame_audit_log;
CREATE TRIGGER hall_of_fame_audit_log_immutable
  BEFORE UPDATE OR DELETE ON hall_of_fame_audit_log
  FOR EACH ROW EXECUTE FUNCTION hall_of_fame_audit_log_immutable();
