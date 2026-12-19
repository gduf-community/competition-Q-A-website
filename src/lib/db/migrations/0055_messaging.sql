ALTER TABLE competition_team ADD COLUMN IF NOT EXISTS accepts_messages boolean NOT NULL DEFAULT true;

-- Stable pair order is business owner then recipient, independent of who speaks first.
CREATE TABLE IF NOT EXISTS messaging_thread (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK (kind IN ('team','registration','admin')), source_id uuid NOT NULL,
 owner_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 peer_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(kind,source_id,owner_id,peer_id), CHECK(owner_id <> peer_id)
);
CREATE INDEX IF NOT EXISTS messaging_owner_idx ON messaging_thread(owner_id,updated_at,id);
CREATE INDEX IF NOT EXISTS messaging_peer_idx ON messaging_thread(peer_id,updated_at,id);

CREATE TABLE IF NOT EXISTS messaging_member (
 thread_id uuid NOT NULL REFERENCES messaging_thread(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 read_seq integer NOT NULL DEFAULT 0 CHECK (read_seq >= 0), muted boolean NOT NULL DEFAULT false,
 PRIMARY KEY(thread_id,user_id)
);
CREATE INDEX IF NOT EXISTS messaging_inbox_idx ON messaging_member(user_id,thread_id);
CREATE TABLE IF NOT EXISTS messaging_message (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 thread_id uuid NOT NULL REFERENCES messaging_thread(id) ON DELETE CASCADE,
 seq integer NOT NULL CHECK (seq > 0), sender_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 client_id uuid NOT NULL, request_ref text NOT NULL, ciphertext text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(thread_id,seq), UNIQUE(sender_id,client_id)
);
CREATE INDEX IF NOT EXISTS messaging_sender_time_idx ON messaging_message(sender_id,created_at);
CREATE TABLE IF NOT EXISTS messaging_block (
 user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 blocked_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id,blocked_id), CHECK(user_id <> blocked_id)
);
CREATE TABLE IF NOT EXISTS messaging_report (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 message_id uuid NOT NULL REFERENCES messaging_message(id) ON DELETE CASCADE,
 reporter_id uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
 reason_ciphertext text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 action text CHECK(action IN ('dismiss','restrict')), UNIQUE(message_id,reporter_id)
);
CREATE INDEX IF NOT EXISTS messaging_pending_idx ON messaging_report(created_at,id) WHERE action IS NULL;
-- Receipts contain identifiers only, independent of short-lived network telemetry.
CREATE TABLE IF NOT EXISTS messaging_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL, grant_id uuid NOT NULL,
 target_id uuid NOT NULL, subject_id uuid NOT NULL, action text NOT NULL CHECK (action IN ('send','dismiss','restrict')),
 restricted_until timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messaging_restriction_idx ON messaging_audit(target_id,restricted_until) WHERE restricted_until IS NOT NULL;
