-- A cached policy may be used only during a persisted read lease. Writers take
-- the exclusive gate and wait out every existing lease before they can commit.
CREATE TABLE IF NOT EXISTS access_policy_cache_lease (
  instance_id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS access_policy_cache_lease_expiry_idx ON access_policy_cache_lease(expires_at);
CREATE OR REPLACE FUNCTION wait_access_policy_read_leases() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE deadline timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(867091235);
  LOOP
    SELECT max(expires_at) INTO deadline FROM access_policy_cache_lease WHERE expires_at > clock_timestamp();
    EXIT WHEN deadline IS NULL;
    PERFORM pg_sleep(greatest(0, extract(epoch FROM deadline - clock_timestamp())));
  END LOOP;
  DELETE FROM access_policy_cache_lease WHERE expires_at <= clock_timestamp();
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS access_policy_wait_read_leases ON access_policy;
CREATE TRIGGER access_policy_wait_read_leases BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON access_policy
FOR EACH STATEMENT EXECUTE FUNCTION wait_access_policy_read_leases();
