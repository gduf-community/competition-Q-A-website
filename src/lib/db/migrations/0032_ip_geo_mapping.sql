-- Independent of 24h logs. Replaying this migration preserves confirmed mappings.
CREATE TABLE IF NOT EXISTS ip_geo_mapping (
  ip inet PRIMARY KEY CHECK (masklen(ip) = CASE family(ip) WHEN 4 THEN 32 ELSE 128 END),
  local_result jsonb NOT NULL,
  remote_result jsonb,
  display_result jsonb NOT NULL,
  coverage varchar(16) NOT NULL CHECK (coverage IN ('unknown','country','province','city')),
  conflict boolean NOT NULL DEFAULT false,
  eligible boolean NOT NULL,
  status varchar(32) NOT NULL CHECK (status IN ('local','pending_enrichment','enriched','checked','failed','excluded')),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz,
  next_retry_at timestamptz NOT NULL,
  local_expires_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error varchar(32),
  lease_token uuid,
  lease_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ip_geo_mapping_due_idx ON ip_geo_mapping(next_retry_at) WHERE eligible = true;
CREATE INDEX IF NOT EXISTS ip_geo_mapping_last_seen_idx ON ip_geo_mapping(last_seen_at);
CREATE TABLE IF NOT EXISTS ip_geo_daily_budget (
  day date PRIMARY KEY,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  next_call_at timestamptz,
  stop_until timestamptz,
  last_error varchar(32)
);
