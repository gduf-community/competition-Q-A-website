CREATE TABLE IF NOT EXISTS access_log (
  id BIGSERIAL PRIMARY KEY,
  ip VARCHAR(64) NOT NULL,
  ip_hash VARCHAR(128),
  country VARCHAR(64),
  province VARCHAR(64),
  city VARCHAR(64),
  isp VARCHAR(128),
  path TEXT,
  method VARCHAR(16),
  user_agent TEXT,
  referer TEXT,
  is_guangdong BOOLEAN NOT NULL DEFAULT FALSE,
  is_whitelisted BOOLEAN NOT NULL DEFAULT FALSE,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  risk_level VARCHAR(32) NOT NULL DEFAULT 'low',
  reason TEXT,
  user_id UUID REFERENCES "user"(id) ON DELETE SET NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS access_log_created_at_idx
  ON access_log(created_at);

CREATE INDEX IF NOT EXISTS access_log_ip_created_at_idx
  ON access_log(ip, created_at);

CREATE INDEX IF NOT EXISTS access_log_risk_created_at_idx
  ON access_log(risk_level, created_at);

CREATE INDEX IF NOT EXISTS access_log_blocked_created_at_idx
  ON access_log(is_blocked, created_at);

CREATE TABLE IF NOT EXISTS ip_whitelist (
  id BIGSERIAL PRIMARY KEY,
  ip_cidr VARCHAR(128) NOT NULL,
  remark TEXT,
  created_by UUID REFERENCES "user"(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS ip_whitelist_ip_cidr_unique
  ON ip_whitelist(ip_cidr);

CREATE INDEX IF NOT EXISTS ip_whitelist_enabled_expires_at_idx
  ON ip_whitelist(enabled, expires_at);

CREATE TABLE IF NOT EXISTS access_policy (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  policy_type VARCHAR(64) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS access_policy_policy_type_unique
  ON access_policy(policy_type);

CREATE INDEX IF NOT EXISTS access_policy_enabled_updated_at_idx
  ON access_policy(enabled, updated_at);
