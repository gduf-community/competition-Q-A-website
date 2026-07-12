CREATE TABLE IF NOT EXISTS "notice_read_state" (
  "user_id" uuid NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "notice_id" uuid NOT NULL REFERENCES "competition_notice"("id") ON DELETE CASCADE,
  "read_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "notice_read_state_user_id_notice_id_pk" PRIMARY KEY("user_id", "notice_id")
);

CREATE INDEX IF NOT EXISTS "notice_read_state_user_read_at_idx"
  ON "notice_read_state" ("user_id", "read_at");
