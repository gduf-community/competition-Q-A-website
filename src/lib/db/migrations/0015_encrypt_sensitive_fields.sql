ALTER TABLE "user"
  ADD COLUMN IF NOT EXISTS "email_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "email_ciphertext" text,
  ADD COLUMN IF NOT EXISTS "student_no_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "student_no_ciphertext" text,
  ADD COLUMN IF NOT EXISTS "phone_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "phone_ciphertext" text;

CREATE UNIQUE INDEX IF NOT EXISTS "user_email_hash_unique" ON "user"("email_hash");

ALTER TABLE "registration_team_member"
  ADD COLUMN IF NOT EXISTS "student_no_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "student_no_ciphertext" text,
  ADD COLUMN IF NOT EXISTS "phone_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "phone_ciphertext" text,
  ADD COLUMN IF NOT EXISTS "email_hash" varchar(64),
  ADD COLUMN IF NOT EXISTS "email_ciphertext" text;
