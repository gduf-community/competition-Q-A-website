-- 照片申请类型在提交时固定：initial（首次照片）/ rephoto（active 换照）。
ALTER TABLE hall_of_fame_photo_request
  ADD COLUMN IF NOT EXISTS request_kind varchar(16) NOT NULL DEFAULT 'initial';

-- 现有 active 成员的待审申请按换照处理；历史已通过申请保持默认。
UPDATE hall_of_fame_photo_request r
SET request_kind = 'rephoto'
WHERE r.status = 'pending'
  AND EXISTS (
    SELECT 1 FROM hall_of_fame_entry e
    WHERE e.id = r.entry_id AND e.status = 'active'
  );
