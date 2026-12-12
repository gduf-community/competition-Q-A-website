-- Registration source, separate from effective grants and mutable profile attributes.
ALTER TABLE "user" ADD COLUMN IF NOT EXISTS analytics_student_kind varchar(16) NOT NULL DEFAULT 'unknown'
  CHECK (analytics_student_kind IN ('student','teacher','unknown','test'));
-- Additive participant facts; no historical rows or business statuses are rewritten.
-- Detach a removed source without cascading into analytics or blocking prior deletion semantics.
CREATE TABLE IF NOT EXISTS registration_participant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid REFERENCES registration(id) ON DELETE SET NULL,
  revision_id uuid REFERENCES registration_revision(id) ON DELETE SET NULL,
  revision_no integer NOT NULL,
  source_slot varchar(40) NOT NULL,
  participant_key varchar(80),
  user_id uuid REFERENCES "user"(id) ON DELETE SET NULL,
  verified_student_key uuid,
  member_role varchar(16) NOT NULL CHECK (member_role IN ('applicant','leader','member','advisor')),
  identity_trust varchar(16) NOT NULL CHECK (identity_trust IN ('verified','unresolved','conflict')),
  identity_source varchar(80) NOT NULL,
  identity_version integer NOT NULL DEFAULT 1,
  academic_snapshot_json jsonb NOT NULL,
  snapshot_source varchar(40) NOT NULL DEFAULT 'registration-revision',
  snapshot_version integer NOT NULL DEFAULT 1,
  observed_at timestamptz NOT NULL,
  submitted_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT registration_participant_slot_unique UNIQUE(registration_id, revision_no, source_slot),
  CONSTRAINT registration_participant_identity_check CHECK (
    (identity_trust = 'verified' AND participant_key IS NOT NULL AND member_role <> 'advisor' AND
      ((user_id IS NOT NULL AND verified_student_key IS NULL AND participant_key = 'user:' || user_id::text) OR
       (user_id IS NULL AND verified_student_key IS NOT NULL AND participant_key = 'student:' || verified_student_key::text))) OR
    (identity_trust IN ('unresolved','conflict') AND user_id IS NULL AND verified_student_key IS NULL AND participant_key IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS registration_participant_registration_idx ON registration_participant(registration_id, revision_no);
CREATE INDEX IF NOT EXISTS registration_participant_key_time_idx ON registration_participant(participant_key, submitted_at) WHERE participant_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS registration_participant_user_idx ON registration_participant(user_id) WHERE user_id IS NOT NULL;

-- Keep the operator's historical UUID even if the account is later removed.
CREATE TABLE IF NOT EXISTS registration_participant_identity_change (
  id uuid PRIMARY KEY,
  participant_id uuid NOT NULL REFERENCES registration_participant(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  request_hash varchar(64) NOT NULL,
  previous_identity_json jsonb NOT NULL,
  next_identity_json jsonb NOT NULL,
  identity_version integer NOT NULL,
  evidence_reference varchar(300) NOT NULL,
  reason varchar(500) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS registration_participant_identity_change_idx ON registration_participant_identity_change(participant_id, created_at);
CREATE OR REPLACE FUNCTION guard_registration_participant_identity_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'participant identity correction audit is immutable';
END $$;
DROP TRIGGER IF EXISTS registration_participant_identity_change_immutable ON registration_participant_identity_change;
CREATE TRIGGER registration_participant_identity_change_immutable BEFORE UPDATE OR DELETE ON registration_participant_identity_change
FOR EACH ROW EXECUTE FUNCTION guard_registration_participant_identity_change();

-- A user removed from a third party's submission must not leave a stale verified key.
CREATE OR REPLACE FUNCTION detach_registration_participant_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.revision_id IS NULL OR NEW.registration_id IS NULL THEN
    NEW.registration_id := NULL;
    NEW.revision_id := NULL;
  END IF;
  IF OLD.user_id IS NOT NULL AND NEW.user_id IS NULL AND NEW.participant_key = OLD.participant_key THEN
    NEW.participant_key := NULL;
    NEW.identity_trust := 'unresolved';
    NEW.identity_source := 'deleted-account';
    NEW.identity_version := OLD.identity_version + 1;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS registration_participant_user_detached ON registration_participant;
CREATE TRIGGER registration_participant_user_detached BEFORE UPDATE OF user_id, registration_id, revision_id ON registration_participant
FOR EACH ROW EXECUTE FUNCTION detach_registration_participant_user();

-- The revision is the evidence; never backdate a later profile or role change.
CREATE OR REPLACE FUNCTION analytics_participant_candidates(p_revision_id uuid)
RETURNS TABLE(registration_id uuid, revision_id uuid, revision_no integer, source_slot text,
  participant_key text, user_id uuid, member_role text, identity_trust text, identity_source text,
  academic_snapshot_json jsonb, observed_at timestamptz, submitted_at timestamptz)
LANGUAGE sql STABLE AS $$
  WITH revision AS (
    SELECT v.*, r.applicant_user_id, r.apply_mode,
      v.created_by = r.applicant_user_id AND v.applicant_snapshot_json->>'userId' = r.applicant_user_id::text
        AND v.applicant_snapshot_json->>'accountKind' = 'student' AS verified_applicant
    FROM registration_revision v JOIN registration r ON r.id = v.registration_id
    WHERE v.id = p_revision_id AND v.action_type IN ('submit','resubmit')
  )
  SELECT v.registration_id, v.id, v.revision_no, 'applicant'::text,
    CASE WHEN v.verified_applicant THEN 'user:' || v.applicant_user_id::text END,
    CASE WHEN v.verified_applicant THEN v.applicant_user_id END,
    CASE WHEN v.apply_mode = 'team' THEN 'leader' ELSE 'applicant' END,
    CASE WHEN v.verified_applicant THEN 'verified' ELSE 'unresolved' END,
    CASE WHEN v.verified_applicant THEN 'authenticated-student'
      WHEN v.applicant_snapshot_json->>'accountKind' IN ('teacher','test') THEN 'non-student'
      ELSE 'unknown-account-kind' END,
    jsonb_build_object('college', v.applicant_snapshot_json->>'college', 'major', v.applicant_snapshot_json->>'major',
      'grade', v.applicant_snapshot_json->>'grade'), v.created_at, v.created_at
  FROM revision v
  UNION ALL
  SELECT v.registration_id, v.id, v.revision_no, 'team:' || (m.ordinality - 1)::text, NULL, NULL,
    CASE WHEN m.value->>'memberRole' = 'advisor' THEN 'advisor'
      WHEN m.value->>'isLeader' = 'true' THEN 'leader' ELSE 'member' END,
    'unresolved', 'unverified-submission',
    jsonb_build_object('college', m.value->>'college', 'major', m.value->>'major', 'grade', m.value->>'grade'),
    v.created_at, v.created_at
  FROM revision v CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(v.team_snapshot_json) = 'array' THEN v.team_snapshot_json ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS m(value, ordinality)
  WHERE (m.ordinality = 1 AND m.value->>'isLeader' = 'true'
    AND m.value->'identity'->>'source' = 'server-applicant'
    AND m.value->'identity'->>'userId' = v.applicant_user_id::text) IS NOT TRUE;
$$;

CREATE OR REPLACE FUNCTION append_analytics_participants(p_revision_id uuid) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE inserted_count integer;
BEGIN
  INSERT INTO registration_participant(registration_id, revision_id, revision_no, source_slot, participant_key,
    user_id, member_role, identity_trust, identity_source, academic_snapshot_json, observed_at, submitted_at)
  SELECT * FROM analytics_participant_candidates(p_revision_id)
  ON CONFLICT(registration_id, revision_no, source_slot) DO NOTHING;
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN inserted_count;
END $$;
CREATE OR REPLACE FUNCTION append_registration_participant_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.action_type IN ('submit','resubmit') THEN PERFORM append_analytics_participants(NEW.id); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS registration_revision_participants ON registration_revision;
CREATE TRIGGER registration_revision_participants AFTER INSERT ON registration_revision
FOR EACH ROW EXECUTE FUNCTION append_registration_participant_revision();


-- One bounded batch, using the stable revision UUID as a checkpoint. No profile or PII is returned.
CREATE OR REPLACE FUNCTION backfill_analytics_participants(p_after uuid DEFAULT NULL,
  p_batch integer DEFAULT 200, p_apply boolean DEFAULT false)
RETURNS TABLE(checkpoint uuid, revisions integer, expected_rows integer, missing_rows integer,
  changed_rows integer, unresolved_rows integer, inserted_rows integer)
LANGUAGE plpgsql AS $$
BEGIN
  IF p_batch IS NULL OR p_batch NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'batch must be 1..1000'; END IF;
  WITH page AS MATERIALIZED (
      SELECT v.id FROM registration_revision v WHERE v.action_type IN ('submit','resubmit')
        AND (p_after IS NULL OR v.id > p_after) ORDER BY v.id LIMIT p_batch
    ), candidates AS MATERIALIZED (
      SELECT c.* FROM page CROSS JOIN LATERAL analytics_participant_candidates(page.id) c
    ), existing AS (
      SELECT c.*, p.id AS existing_id, p.identity_trust AS existing_trust,
        (p.participant_key IS DISTINCT FROM c.participant_key OR p.academic_snapshot_json IS DISTINCT FROM c.academic_snapshot_json
          OR p.identity_trust IS DISTINCT FROM c.identity_trust) AS changed
      FROM candidates c LEFT JOIN registration_participant p ON p.registration_id = c.registration_id
        AND p.revision_no = c.revision_no AND p.source_slot = c.source_slot
    )
    SELECT (SELECT id FROM page ORDER BY id DESC LIMIT 1), (SELECT count(*)::int FROM page), count(*)::int,
      count(*) FILTER (WHERE existing_id IS NULL)::int, count(*) FILTER (WHERE existing_id IS NOT NULL AND changed)::int,
      count(*) FILTER (WHERE coalesce(existing_trust, identity_trust) <> 'verified' AND member_role <> 'advisor'
        AND identity_source <> 'non-student')::int
    INTO checkpoint, revisions, expected_rows, missing_rows, changed_rows, unresolved_rows FROM existing;
  inserted_rows := 0;
  IF p_apply AND missing_rows > 0 THEN
    SELECT coalesce(sum(append_analytics_participants(id)),0)::int INTO inserted_rows FROM (
      SELECT v.id FROM registration_revision v WHERE v.action_type IN ('submit','resubmit')
        AND (p_after IS NULL OR v.id>p_after) AND v.id<=checkpoint ORDER BY v.id LIMIT p_batch
    ) page;
  END IF;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION backfill_analytics_participants(uuid,integer,boolean) FROM PUBLIC;

-- Database maintenance only. Lock the observed version and persist the correction and audit atomically.
CREATE OR REPLACE FUNCTION correct_analytics_participant(p_request uuid, p_participant uuid, p_actor uuid,
  p_version integer, p_user uuid, p_student uuid, p_evidence text, p_reason text)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  old_fact registration_participant;
  prior registration_participant_identity_change;
  new_identity jsonb;
  fingerprint text;
BEGIN
  IF p_request IS NULL OR p_version IS NULL OR nullif(btrim(p_reason),'') IS NULL
    OR nullif(btrim(p_evidence),'') IS NULL OR num_nonnulls(p_user,p_student)>1 THEN
    RAISE EXCEPTION 'invalid identity evidence';
  END IF;
  SELECT * INTO STRICT old_fact FROM registration_participant WHERE id=p_participant FOR UPDATE;
  IF NOT EXISTS (SELECT FROM "user" u JOIN role_assignment a ON a.user_id=u.id
    WHERE u.id=p_actor AND u.status='active' AND a.scope_type='global' AND a.role='super_admin'
      AND a.competition_id IS NULL AND a.club_slug IS NULL AND a.revoked_at IS NULL
      AND (a.expires_at IS NULL OR a.expires_at>clock_timestamp())) THEN
    RAISE EXCEPTION 'identity correction denied';
  END IF;
  fingerprint := encode(sha256(convert_to(jsonb_build_array(p_participant,p_actor,p_version,p_user,p_student,p_evidence,p_reason)::text,'UTF8')),'hex');
  SELECT * INTO prior FROM registration_participant_identity_change WHERE id=p_request;
  IF FOUND THEN
    IF prior.request_hash <> fingerprint THEN RAISE EXCEPTION 'identity request conflict'; END IF;
    RETURN prior.identity_version;
  END IF;
  IF old_fact.registration_id IS NULL OR old_fact.member_role='advisor' OR old_fact.identity_version<>p_version THEN RAISE EXCEPTION 'identity version or role conflict'; END IF;
  IF p_user IS NOT NULL AND NOT EXISTS (SELECT FROM "user" WHERE id=p_user AND analytics_student_kind='student') THEN
    RAISE EXCEPTION 'student account evidence required';
  END IF;
  UPDATE registration_participant SET user_id=p_user, verified_student_key=p_student,
    participant_key=coalesce('user:' || p_user::text,'student:' || p_student::text),
    identity_trust=CASE WHEN p_user IS NULL AND p_student IS NULL THEN 'conflict' ELSE 'verified' END,
    identity_source='manual-verification', identity_version=identity_version+1
    WHERE id=p_participant
    RETURNING jsonb_build_object('key',participant_key,'trust',identity_trust,'source',identity_source) INTO new_identity;
  INSERT INTO registration_participant_identity_change(id,participant_id,actor_user_id,request_hash,
    previous_identity_json,next_identity_json,identity_version,evidence_reference,reason)
  VALUES(p_request,p_participant,p_actor,fingerprint,jsonb_build_object('key',old_fact.participant_key,
    'trust',old_fact.identity_trust,'source',old_fact.identity_source),new_identity,p_version+1,p_evidence,p_reason);
  RETURN p_version+1;
END $$;
REVOKE ALL ON FUNCTION correct_analytics_participant(uuid,uuid,uuid,integer,uuid,uuid,text,text) FROM PUBLIC;
