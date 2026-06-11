ALTER TABLE award_certificate
  ADD COLUMN IF NOT EXISTS image_thumb_url text,
  ADD COLUMN IF NOT EXISTS image_large_url text,
  ADD COLUMN IF NOT EXISTS show_on_homepage boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS award_certificate_homepage_showcase_idx
  ON award_certificate(status, show_on_homepage, display_order, created_at);
