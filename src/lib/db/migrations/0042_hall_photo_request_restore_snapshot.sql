-- 照片申请：记录 active 换照通过前的正式照片，支持“撤销误通过”时恢复。
ALTER TABLE hall_of_fame_photo_request
  ADD COLUMN IF NOT EXISTS restore_photo_key varchar(512),
  ADD COLUMN IF NOT EXISTS restore_photo_thumb_key varchar(512);
