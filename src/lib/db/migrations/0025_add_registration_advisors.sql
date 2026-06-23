CREATE TABLE IF NOT EXISTS registration_advisor (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  registration_id UUID NOT NULL REFERENCES registration(id) ON DELETE CASCADE,
  name VARCHAR(100) NOT NULL,
  college VARCHAR(120),
  major VARCHAR(120),
  phone VARCHAR(64),
  phone_hash VARCHAR(64),
  phone_ciphertext TEXT,
  email VARCHAR(255),
  email_hash VARCHAR(64),
  email_ciphertext TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS registration_advisor_registration_idx
  ON registration_advisor (registration_id);
