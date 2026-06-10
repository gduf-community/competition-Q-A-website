-- 奖状展示表（幂等）
-- 学生报名成功后可上传奖状图片（PNG/JPG），与比赛绑定

DO $$ BEGIN
  CREATE TYPE award_status AS ENUM ('pending', 'approved', 'rejected');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS award_certificate (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  competition_id    varchar(64) NOT NULL,
  competition_title varchar(300) NOT NULL,
  award_level       varchar(120),
  image_url         text NOT NULL,
  status            award_status NOT NULL DEFAULT 'pending',
  reviewer_id       uuid,
  review_comment    text,
  reviewed_at       timestamptz,
  display_order     integer NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS award_certificate_user_idx ON award_certificate(user_id);
CREATE INDEX IF NOT EXISTS award_certificate_competition_idx ON award_certificate(competition_id);
CREATE INDEX IF NOT EXISTS award_certificate_status_idx ON award_certificate(status);
