-- A display-only search projection. Never use it to authenticate an email address.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS email_masked varchar(255);
-- Existing encrypted rows are backfilled by personal-data:backfill with the
-- application encryption key; SQL must not replace ciphertext with plaintext.
