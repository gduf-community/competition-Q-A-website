-- 奖状获奖成员表（幂等）
-- 奖状上传者可凭准确邮箱或学号查找已注册用户并关联为获奖成员；
-- 关联成功后，该奖状也会出现在成员「我的成果」列表中。

CREATE TABLE IF NOT EXISTS award_certificate_member (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  award_certificate_id UUID NOT NULL REFERENCES award_certificate(id) ON DELETE CASCADE,
  user_id              UUID NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  added_by             UUID REFERENCES "user"(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS award_certificate_member_award_user_unique
  ON award_certificate_member(award_certificate_id, user_id);

CREATE INDEX IF NOT EXISTS award_certificate_member_award_idx
  ON award_certificate_member(award_certificate_id);

CREATE INDEX IF NOT EXISTS award_certificate_member_user_idx
  ON award_certificate_member(user_id);
