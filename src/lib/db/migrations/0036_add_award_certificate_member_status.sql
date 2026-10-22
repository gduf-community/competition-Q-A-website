-- 奖状成员核验状态（幂等）
-- 成员行新增核验状态机：上传/添加时为 pending；管理员批准奖状时整体转为 verified；
-- 移除采用软删除（removed），保留审计并允许之后重新关联。
-- 公开展示（首页墙/图库/详情）仅展示「奖状 approved + 成员 verified」的名单。

DO $$ BEGIN
  CREATE TYPE award_member_status AS ENUM ('pending', 'verified', 'removed');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE award_certificate_member
  ADD COLUMN IF NOT EXISTS status      award_member_status NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS source      varchar(32) NOT NULL DEFAULT 'upload',
  ADD COLUMN IF NOT EXISTS verified_by uuid REFERENCES "user"(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS removed_at  timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at  timestamptz NOT NULL DEFAULT now();

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'award_certificate_member_source_check'
  ) THEN
    ALTER TABLE award_certificate_member
      ADD CONSTRAINT award_certificate_member_source_check
      CHECK (source IN ('upload', 'owner_added'));
  END IF;
END $$;

-- 回填 source：与奖状上传者同行的成员为上传者本人，其余为上传者添加的协作成员。
UPDATE award_certificate_member m
SET source = CASE WHEN m.user_id = ac.user_id THEN 'upload' ELSE 'owner_added' END,
    updated_at = now()
FROM award_certificate ac
WHERE ac.id = m.award_certificate_id;

-- 回填 status：历史已批准奖状的成员名单随奖状审核整体核验。
UPDATE award_certificate_member m
SET status = 'verified',
    verified_by = ac.reviewer_id,
    verified_at = COALESCE(ac.reviewed_at, now()),
    updated_at = now()
FROM award_certificate ac
WHERE ac.id = m.award_certificate_id
  AND ac.status = 'approved'
  AND m.status = 'pending';

-- 唯一约束改为部分索引：removed 行不占位，同一成员移除后可重新关联。
DROP INDEX IF EXISTS award_certificate_member_award_user_unique;
CREATE UNIQUE INDEX IF NOT EXISTS award_certificate_member_award_user_unique
  ON award_certificate_member(award_certificate_id, user_id)
  WHERE status <> 'removed';
