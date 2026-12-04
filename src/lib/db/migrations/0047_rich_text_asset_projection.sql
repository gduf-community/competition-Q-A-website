-- Objects are stored under fresh immutable keys. Only the current resource key
-- grants publication; uncommitted or old projection rows never grant access.
CREATE TABLE IF NOT EXISTS rich_text_asset_projection (
  content_storage_key varchar(512) PRIMARY KEY,
  image_keys text[] NOT NULL
);
CREATE INDEX IF NOT EXISTS rich_text_asset_projection_keys_idx
ON rich_text_asset_projection USING gin(image_keys);
