-- No automatic matching by name, role or email. Publishing a profile and
-- accepting site-team messages are independent decisions.
CREATE TABLE IF NOT EXISTS site_team_member (
  member_key varchar(64) PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
  accepts_messages boolean NOT NULL DEFAULT false
);

-- 0055 uses a column constraint for kind. Drizzle uses a table constraint.
ALTER TABLE messaging_thread
  DROP CONSTRAINT IF EXISTS messaging_thread_kind_check,
  DROP CONSTRAINT IF EXISTS messaging_thread_check,
  ADD CONSTRAINT messaging_thread_check CHECK (
    owner_id <> peer_id AND last_seq >= 0
    AND kind IN ('team', 'registration', 'admin', 'site')
    AND (kind <> 'site' OR source_id = owner_id)
  );
