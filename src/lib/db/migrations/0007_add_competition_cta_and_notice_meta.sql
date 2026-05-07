-- 比赛 CTA 字段与通知元数据字段补齐（幂等）

DO $$ BEGIN
  CREATE TYPE competition_cta_type AS ENUM (
    'official_only',
    'official_plus_profile',
    'internal_only'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE notice_priority AS ENUM ('normal', 'important', 'critical');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE notice_delivery_scope AS ENUM ('competition', 'global');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE competition
  ADD COLUMN IF NOT EXISTS official_url varchar(512),
  ADD COLUMN IF NOT EXISTS wechat_article_url varchar(512),
  ADD COLUMN IF NOT EXISTS cta_type competition_cta_type,
  ADD COLUMN IF NOT EXISTS cta_label_override varchar(120);

UPDATE competition
SET cta_type = 'internal_only'
WHERE cta_type IS NULL;

ALTER TABLE competition
  ALTER COLUMN cta_type SET DEFAULT 'internal_only',
  ALTER COLUMN cta_type SET NOT NULL;

ALTER TABLE competition_notice
  ADD COLUMN IF NOT EXISTS priority notice_priority,
  ADD COLUMN IF NOT EXISTS delivery_scope notice_delivery_scope,
  ADD COLUMN IF NOT EXISTS allow_popup boolean,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz;

UPDATE competition_notice
SET priority = 'normal'
WHERE priority IS NULL;

UPDATE competition_notice
SET delivery_scope = 'competition'
WHERE delivery_scope IS NULL;

UPDATE competition_notice
SET allow_popup = false
WHERE allow_popup IS NULL;

ALTER TABLE competition_notice
  ALTER COLUMN priority SET DEFAULT 'normal',
  ALTER COLUMN priority SET NOT NULL,
  ALTER COLUMN delivery_scope SET DEFAULT 'competition',
  ALTER COLUMN delivery_scope SET NOT NULL,
  ALTER COLUMN allow_popup SET DEFAULT false,
  ALTER COLUMN allow_popup SET NOT NULL;
