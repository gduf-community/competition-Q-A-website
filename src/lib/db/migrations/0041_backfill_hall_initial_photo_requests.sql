-- 两段式照片流程：把已有 invited/candidate 条目的 pending 首填照片补录为照片申请。
-- 幂等：已有 pending 申请的条目不重复插入。

INSERT INTO hall_of_fame_photo_request
  (entry_id, applicant_id, photo_key, photo_thumb_key, status, expected_revision)
SELECT
  h.id,
  h.user_id,
  h.pending_portrait_key,
  h.pending_portrait_thumb_key,
  'pending'::hall_of_fame_photo_request_status,
  h.revision
FROM hall_of_fame_entry h
WHERE h.status IN ('invited', 'candidate')
  AND h.pending_portrait_key IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM hall_of_fame_photo_request r
    WHERE r.entry_id = h.id
      AND r.status = 'pending'
  );
