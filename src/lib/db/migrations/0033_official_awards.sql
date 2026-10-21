-- 1. 批次：一次导入/人工转录的唯一来源
CREATE TABLE IF NOT EXISTS official_award_import_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE RESTRICT,
  source_kind text NOT NULL CHECK (source_kind IN ('csv','xlsx','paste','manual','reference')),
  source_label varchar(255) NOT NULL,
  source_file_key varchar(512),       -- 私有对象存储 key，绝不使用公开 URL
  source_sha256 char(64),             -- 原始文件/粘贴内容摘要，仅用于重复提示
  row_layout text NOT NULL CHECK (row_layout IN ('award_per_row','member_per_row')),
  idempotency_key uuid,
  request_sha256 char(64) NOT NULL, -- exact request fingerprint for idempotency conflicts
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','partially_confirmed','confirmed','voided')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  uploaded_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (competition_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS official_award_batch_request_uq
  ON official_award_import_batch(competition_id, uploaded_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS official_award_batch_competition_idx
  ON official_award_import_batch(competition_id, created_at DESC);

-- 2. 经核验的人物身份：跨赛事去重的唯一依据，姓名绝不作为唯一键
CREATE TABLE IF NOT EXISTS official_award_person (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  school_code varchar(80),
  student_no_hmac char(64),           -- 新身份索引使用带密钥 HMAC，不存明文学号
  student_no_ciphertext text,        -- 沿受控密钥的加密存储
  verified_name varchar(100) NOT NULL,
  verify_method text NOT NULL
    CHECK (verify_method IN ('account','student_no','document','manual')),
  verified_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS official_award_person_user_uq
  ON official_award_person(user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS official_award_person_student_uq
  ON official_award_person(school_code, student_no_hmac)
  WHERE school_code IS NOT NULL AND student_no_hmac IS NOT NULL;

-- 3. 官方奖项事实；导入草稿不放这里
CREATE TABLE IF NOT EXISTS official_award (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE RESTRICT,
  origin_batch_id uuid NOT NULL,
  award_year integer CHECK (award_year BETWEEN 1950 AND 2200),
  award_date date,
  sub_track varchar(120),
  award_kind text NOT NULL CHECK (award_kind IN ('individual','team')),
  team_name varchar(255),
  award_title_raw varchar(255),       -- 官方奖项名称原文
  level_raw varchar(160),            -- 官方等级原文，允许未知
  level_code text NOT NULL DEFAULT 'unclassified'
    CHECK (level_code IN ('special','first','second','third','excellence','other','unclassified')),
  external_award_no varchar(128),    -- 有官方编号时使用；不可凭空生成业务身份
  status text NOT NULL DEFAULT 'confirmed'
    CHECK (status IN ('confirmed','voided')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  confirmed_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  void_reason text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (competition_id, origin_batch_id)
    REFERENCES official_award_import_batch(competition_id, id) ON DELETE RESTRICT,
  UNIQUE (competition_id, id)
);
CREATE INDEX IF NOT EXISTS official_award_competition_year_status_idx
  ON official_award(competition_id, award_year, status);
CREATE INDEX IF NOT EXISTS official_award_level_idx ON official_award(level_code, status);
CREATE UNIQUE INDEX IF NOT EXISTS official_award_external_no_uq
  ON official_award(competition_id, external_award_no)
  WHERE external_award_no IS NOT NULL AND status = 'confirmed';

-- 4. 原始行：完整原文加密保存，结构化解析与身份决议分离
CREATE TABLE IF NOT EXISTS official_award_import_row (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no > 0),
  group_key varchar(160),            -- 多行一队时的明确组号，绝不按奖级自动猜组
  raw_ciphertext text NOT NULL,      -- 含原始姓名/学号等完整输入的加密原文
  parsed_json jsonb NOT NULL DEFAULT '{}'::jsonb, -- 白名单字段，不放明文学号/电话
  row_status text NOT NULL DEFAULT 'pending'
    CHECK (row_status IN ('pending','suggested','ambiguous','unmatched','ready','confirmed','ignored')),
  award_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (batch_id, row_no),
  FOREIGN KEY (competition_id, batch_id)
    REFERENCES official_award_import_batch(competition_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (competition_id, award_id)
    REFERENCES official_award(competition_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS official_award_row_batch_status_idx
  ON official_award_import_row(batch_id, row_status);
CREATE INDEX IF NOT EXISTS official_award_row_award_idx
  ON official_award_import_row(award_id) WHERE award_id IS NOT NULL;

-- 5. 被官方/人工确认的获奖学生，不等同报名队伍成员
CREATE TABLE IF NOT EXISTS official_award_member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award_id uuid NOT NULL REFERENCES official_award(id) ON DELETE RESTRICT,
  person_id uuid REFERENCES official_award_person(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  official_name varchar(100) NOT NULL,       -- 官方名单中的原始姓名
  display_name varchar(100) NOT NULL,        -- 确认后的展示名；更正不覆盖原文
  student_no_hash char(64),                  -- 复用受保护字段查询逻辑
  student_no_ciphertext text,
  school_snapshot varchar(200),
  college_snapshot varchar(120),
  major_snapshot varchar(120),
  grade_snapshot varchar(64),
  identity_state text NOT NULL DEFAULT 'unverified'
    CHECK (identity_state IN ('verified','unverified')),
  snapshot_source text NOT NULL
    CHECK (snapshot_source IN ('official','registration','manual','unknown')),
  source_registration_id uuid REFERENCES registration(id) ON DELETE RESTRICT,
  source_revision_no integer,
  FOREIGN KEY (source_registration_id, source_revision_no)
    REFERENCES registration_revision(registration_id, revision_no) ON DELETE RESTRICT,
  source_member_kind text
    CHECK (source_member_kind IN ('applicant','team_member')),
  source_member_position integer,
  UNIQUE (award_id, sort_order),
  CHECK ((identity_state='verified' AND person_id IS NOT NULL)
      OR (identity_state='unverified' AND person_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS official_award_member_award_person_uq
  ON official_award_member(award_id, person_id) WHERE person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS official_award_member_person_idx
  ON official_award_member(person_id) WHERE person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS official_award_member_college_major_grade_idx
  ON official_award_member(college_snapshot, major_snapshot, grade_snapshot);

-- 6. 指导老师：允许多人，不进入学生统计，也不默认共享人物身份
CREATE TABLE IF NOT EXISTS official_award_advisor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  award_id uuid NOT NULL REFERENCES official_award(id) ON DELETE RESTRICT,
  sort_order integer NOT NULL CHECK (sort_order >= 0),
  official_name varchar(100),
  display_name varchar(100) NOT NULL,
  college_snapshot varchar(120),
  major_snapshot varchar(120),
  snapshot_source text NOT NULL
    CHECK (snapshot_source IN ('official','registration','manual')),
  source_registration_id uuid REFERENCES registration(id) ON DELETE RESTRICT,
  source_revision_no integer,
  FOREIGN KEY (source_registration_id, source_revision_no)
    REFERENCES registration_revision(registration_id, revision_no) ON DELETE RESTRICT,
  UNIQUE (award_id, sort_order)
);
CREATE INDEX IF NOT EXISTS official_award_advisor_award_idx ON official_award_advisor(award_id);

-- 7. 不可变操作审计：所有修订、归并、撤销、导入确认同事务追加
CREATE TABLE IF NOT EXISTS official_award_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE RESTRICT,
  subject_type text NOT NULL
    CHECK (subject_type IN ('batch','row','award','person')),
  subject_id uuid NOT NULL,
  action text NOT NULL,
  actor_user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  before_version integer,
  after_version integer,
  request_id uuid NOT NULL,
  reason text,
  changes_json jsonb NOT NULL DEFAULT '{}'::jsonb, -- 字段名/非敏感差异，不写学号明文
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS official_award_audit_scope_idx
  ON official_award_audit_log(competition_id, created_at DESC);

-- Keep official source bytes and business audit immutable, including direct SQL writes.
CREATE OR REPLACE FUNCTION official_award_reject_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  -- Preserve ON DELETE SET NULL for account removal; business audit fields stay immutable.
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1
     AND OLD.actor_user_id IS NOT NULL AND NEW.actor_user_id IS NULL
     AND (to_jsonb(NEW) - 'actor_user_id') = (to_jsonb(OLD) - 'actor_user_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Official award audit is append-only' USING ERRCODE = '23514';
END $$;
DROP TRIGGER IF EXISTS official_award_audit_immutable ON official_award_audit_log;
CREATE TRIGGER official_award_audit_immutable BEFORE UPDATE OR DELETE ON official_award_audit_log
FOR EACH ROW EXECUTE FUNCTION official_award_reject_audit_mutation();

CREATE OR REPLACE FUNCTION official_award_preserve_raw() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Official award source cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.raw_ciphertext IS DISTINCT FROM OLD.raw_ciphertext
     OR NEW.batch_id IS DISTINCT FROM OLD.batch_id
     OR NEW.competition_id IS DISTINCT FROM OLD.competition_id
     OR NEW.row_no IS DISTINCT FROM OLD.row_no THEN
    RAISE EXCEPTION 'Official award source is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS official_award_row_raw_immutable ON official_award_import_row;
CREATE TRIGGER official_award_row_raw_immutable BEFORE UPDATE OR DELETE ON official_award_import_row
FOR EACH ROW EXECUTE FUNCTION official_award_preserve_raw();

CREATE OR REPLACE FUNCTION official_award_preserve_batch_source() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Official award batch cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF (NEW.competition_id, NEW.source_kind, NEW.source_label, NEW.source_file_key,
      NEW.source_sha256, NEW.row_layout, NEW.idempotency_key, NEW.request_sha256)
     IS DISTINCT FROM
     (OLD.competition_id, OLD.source_kind, OLD.source_label, OLD.source_file_key,
      OLD.source_sha256, OLD.row_layout, OLD.idempotency_key, OLD.request_sha256) THEN
    RAISE EXCEPTION 'Official award batch source is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS official_award_batch_source_immutable ON official_award_import_batch;
CREATE TRIGGER official_award_batch_source_immutable BEFORE UPDATE OR DELETE ON official_award_import_batch
FOR EACH ROW EXECUTE FUNCTION official_award_preserve_batch_source();
