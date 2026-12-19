-- Only the captain can retrieve this draft. Existing teams keep the usual empty form.
ALTER TABLE competition_team ADD COLUMN IF NOT EXISTS registration_draft_ciphertext text;
