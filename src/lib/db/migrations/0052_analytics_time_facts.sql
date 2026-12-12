-- #152: additive time facts. No historical publication/window is inferred here.
CREATE TABLE IF NOT EXISTS competition_registration_window (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE CASCADE,
  episode_id uuid NOT NULL,
  window_version integer NOT NULL CHECK (window_version > 0),
  start_at timestamptz,
  end_at timestamptz,
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source varchar(32) NOT NULL CHECK (source IN ('live','observed-current')),
  operator_user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  command_id uuid UNIQUE,
  CONSTRAINT competition_registration_window_range CHECK (start_at IS NULL OR end_at IS NULL OR end_at > start_at),
  CONSTRAINT competition_registration_window_effective CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CONSTRAINT competition_registration_window_episode_version_idx UNIQUE (competition_id, episode_id, window_version)
);
CREATE UNIQUE INDEX IF NOT EXISTS competition_registration_window_current_idx
  ON competition_registration_window (competition_id) WHERE effective_to IS NULL;
CREATE INDEX IF NOT EXISTS competition_registration_window_time_idx
  ON competition_registration_window (competition_id, effective_from, id);

CREATE TABLE IF NOT EXISTS competition_registration_publication (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE CASCADE,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source varchar(32) NOT NULL CHECK (source IN ('status-transition','admin-attested')),
  confidence varchar(16) NOT NULL CHECK (confidence IN ('confirmed','attested')),
  operator_user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  evidence text,
  supersedes_id uuid UNIQUE REFERENCES competition_registration_publication(id),
  CHECK ((source='status-transition' AND confidence='confirmed' AND supersedes_id IS NULL) OR
    (source='admin-attested' AND confidence='attested' AND length(trim(coalesce(evidence,''))) > 0))
);
CREATE INDEX IF NOT EXISTS competition_registration_publication_time_idx
  ON competition_registration_publication (competition_id, occurred_at, id);
-- Exact business events already have immutable identities: registration_revision.id
-- and registration_audit_log.id. Keep their original times and member snapshots.
CREATE INDEX IF NOT EXISTS registration_revision_submit_time_idx
  ON registration_revision (created_at, registration_id, revision_no)
  WHERE action_type IN ('submit','resubmit');

-- Pre-existing audit rows have no reliable tie-breaker or revision pointer.
-- Leave both NULL on those rows. Only future inserts receive sequence values.
CREATE SEQUENCE IF NOT EXISTS registration_audit_event_order_seq;
ALTER TABLE registration_audit_log ADD COLUMN IF NOT EXISTS event_order bigint;
ALTER TABLE registration_audit_log ADD COLUMN IF NOT EXISTS revision_no integer;
ALTER TABLE registration_audit_log ALTER COLUMN event_order SET DEFAULT nextval('registration_audit_event_order_seq');
ALTER SEQUENCE registration_audit_event_order_seq OWNED BY registration_audit_log.event_order;

-- Follow next_after with the same batch size. Never manufacture a publication
-- date from the schedule, creation timestamp or current status.
CREATE OR REPLACE FUNCTION observe_registration_windows(
  after_id uuid DEFAULT NULL, batch_size integer DEFAULT 100, apply_changes boolean DEFAULT false
) RETURNS TABLE(next_after uuid, scanned integer, missing integer, invalid integer, inserted integer)
LANGUAGE plpgsql AS $$
BEGIN
  IF batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'batch_size must be in 1..500';
  END IF;
  RETURN QUERY WITH page AS MATERIALIZED (
    SELECT id, registration_start_at AS a, registration_end_at AS b
    FROM competition WHERE after_id IS NULL OR id > after_id ORDER BY id LIMIT batch_size
  ), candidates AS (
    SELECT * FROM page p WHERE NOT EXISTS (
      SELECT 1 FROM competition_registration_window w WHERE w.competition_id=p.id AND w.effective_to IS NULL
    )
  ), written AS (
    INSERT INTO competition_registration_window(competition_id, episode_id, window_version, start_at, end_at,
      effective_from, source, reason)
    SELECT c.id, gen_random_uuid(), 1, c.a, c.b, clock_timestamp(), 'observed-current', '历史窗口现状盘点'
    FROM candidates c JOIN competition live ON live.id=c.id
    WHERE apply_changes IS TRUE AND (c.a IS NULL OR c.b IS NULL OR c.b > c.a)
      AND live.registration_start_at IS NOT DISTINCT FROM c.a AND live.registration_end_at IS NOT DISTINCT FROM c.b
    ON CONFLICT DO NOTHING RETURNING competition_id
  )
  SELECT (SELECT id FROM page ORDER BY id DESC LIMIT 1), (SELECT count(*)::int FROM page),
    count(*)::int, count(*) FILTER (WHERE b <= a)::int, (SELECT count(*)::int FROM written)
  FROM candidates;
END $$;
