CREATE TABLE IF NOT EXISTS competition_team (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), competition_id uuid NOT NULL REFERENCES competition(id) ON DELETE RESTRICT,
 selected_sub_track varchar(200), scope_key text NOT NULL, captain_user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 name varchar(80) NOT NULL, description text NOT NULL, recruitment_text text NOT NULL, capacity integer NOT NULL,
 status text NOT NULL DEFAULT 'recruiting', version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT competition_team_scope_identity UNIQUE(id,competition_id,scope_key),
 CONSTRAINT competition_team_scope_check CHECK(scope_key=competition_id::text||':'||btrim(coalesce(selected_sub_track,''))),
 CONSTRAINT competition_team_capacity_check CHECK(capacity BETWEEN 2 AND 100 AND version>0),
 CONSTRAINT competition_team_status_check CHECK(status IN ('recruiting','closed','frozen','dissolved'))
);
CREATE INDEX IF NOT EXISTS competition_team_list_idx ON competition_team(competition_id,status,created_at,id);
CREATE TABLE IF NOT EXISTS team_join_application (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, competition_id uuid NOT NULL, scope_key text NOT NULL,
 applicant_user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT, attempt_no integer NOT NULL,
 status text NOT NULL DEFAULT 'pending_leader_review', message text NOT NULL, version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT team_application_team_scope_fk FOREIGN KEY(team_id,competition_id,scope_key) REFERENCES competition_team(id,competition_id,scope_key),
 CONSTRAINT team_application_status_check CHECK(status IN ('pending_leader_review','rejected_by_leader','pending_admin_review','rejected_by_admin','approved','cancelled','expired') AND version>0 AND attempt_no>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS team_application_pending_unique ON team_join_application(scope_key,applicant_user_id) WHERE status IN ('pending_leader_review','pending_admin_review');
CREATE UNIQUE INDEX IF NOT EXISTS team_application_attempt_unique ON team_join_application(team_id,applicant_user_id,attempt_no);
CREATE INDEX IF NOT EXISTS team_application_queue_idx ON team_join_application(competition_id,status,created_at,id);
CREATE TABLE IF NOT EXISTS team_membership (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, competition_id uuid NOT NULL, scope_key text NOT NULL,
 user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT, role text NOT NULL, status text NOT NULL DEFAULT 'active',
 origin text NOT NULL, origin_application_id uuid REFERENCES team_join_application(id) ON DELETE RESTRICT,
 joined_at timestamptz NOT NULL DEFAULT now(), left_at timestamptz, version integer NOT NULL DEFAULT 1,
 CONSTRAINT team_membership_team_scope_fk FOREIGN KEY(team_id,competition_id,scope_key) REFERENCES competition_team(id,competition_id,scope_key),
 CONSTRAINT team_membership_state_check CHECK(status IN ('active','left','removed') AND role IN ('captain','member') AND
 ((origin='create' AND origin_application_id IS NULL AND role='captain') OR (origin='review' AND origin_application_id IS NOT NULL AND role='member')) AND version>0)
);
CREATE UNIQUE INDEX IF NOT EXISTS team_membership_active_scope_unique ON team_membership(scope_key,user_id) WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS team_membership_active_captain_unique ON team_membership(team_id) WHERE status='active' AND role='captain';
CREATE UNIQUE INDEX IF NOT EXISTS team_membership_application_unique ON team_membership(origin_application_id);
CREATE TABLE IF NOT EXISTS team_action_log (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 effective_grant_id uuid REFERENCES role_assignment(id) ON DELETE RESTRICT, team_id uuid NOT NULL REFERENCES competition_team(id) ON DELETE RESTRICT,
 application_id uuid REFERENCES team_join_application(id) ON DELETE RESTRICT, action varchar(64) NOT NULL,
 from_status text, to_status text, reason text, request_id varchar(128) NOT NULL, policy_version varchar(32) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_action_log_team_created_idx ON team_action_log(team_id,created_at);
CREATE OR REPLACE FUNCTION reject_team_log_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'team action log is append only' USING ERRCODE='23514'; END $$;
DROP TRIGGER IF EXISTS team_action_log_immutable ON team_action_log;
CREATE TRIGGER team_action_log_immutable BEFORE UPDATE OR DELETE ON team_action_log FOR EACH ROW EXECUTE FUNCTION reject_team_log_mutation();
CREATE TABLE IF NOT EXISTS team_command_receipt (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 operation varchar(80) NOT NULL, idempotency_key varchar(128) NOT NULL, request_hash varchar(64) NOT NULL,
 result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS team_command_receipt_key_unique ON team_command_receipt(actor_id,operation,idempotency_key);
CREATE TABLE IF NOT EXISTS team_notification_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key varchar(180) NOT NULL, user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 team_id uuid NOT NULL REFERENCES competition_team(id) ON DELETE RESTRICT, application_id uuid REFERENCES team_join_application(id) ON DELETE RESTRICT,
 event_type varchar(64) NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
 attempts integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS team_notification_event_unique ON team_notification_outbox(event_key);
CREATE INDEX IF NOT EXISTS team_notification_pending_idx ON team_notification_outbox(created_at) WHERE delivered_at IS NULL;

-- Deferred checks see the completed command, including create/captain and approve/member pairs.
CREATE OR REPLACE FUNCTION check_team_relations() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_id uuid; team_row competition_team%ROWTYPE; active_count integer; captain_count integer;
BEGIN
 IF TG_TABLE_NAME='competition_team' THEN target_id := NEW.id; ELSE target_id := NEW.team_id; END IF;
 SELECT * INTO team_row FROM competition_team WHERE id=target_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT count(*), count(*) FILTER(WHERE role='captain' AND user_id=team_row.captain_user_id)
 INTO active_count,captain_count FROM team_membership WHERE team_id=target_id AND status='active';
 IF active_count>team_row.capacity OR (team_row.status<>'dissolved' AND captain_count<>1) OR
    (team_row.status='dissolved' AND active_count<>0) THEN
   RAISE EXCEPTION 'team membership invariant' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM team_join_application a WHERE a.team_id=target_id AND a.status='approved' AND NOT EXISTS
   (SELECT 1 FROM team_membership m WHERE m.origin_application_id=a.id AND m.user_id=a.applicant_user_id AND m.team_id=a.team_id))
 OR EXISTS(SELECT 1 FROM team_membership m WHERE m.team_id=target_id AND m.origin='review' AND NOT EXISTS
   (SELECT 1 FROM team_join_application a WHERE a.id=m.origin_application_id AND a.status='approved' AND a.team_id=m.team_id AND a.applicant_user_id=m.user_id)) THEN
   RAISE EXCEPTION 'team approval membership invariant' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS competition_team_relations ON competition_team;
CREATE CONSTRAINT TRIGGER competition_team_relations AFTER INSERT OR UPDATE ON competition_team DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_team_relations();
DROP TRIGGER IF EXISTS team_membership_relations ON team_membership;
CREATE CONSTRAINT TRIGGER team_membership_relations AFTER INSERT OR UPDATE ON team_membership DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_team_relations();
DROP TRIGGER IF EXISTS team_application_relations ON team_join_application;
CREATE CONSTRAINT TRIGGER team_application_relations AFTER INSERT OR UPDATE ON team_join_application DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_team_relations();

CREATE TABLE IF NOT EXISTS team_notification (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key varchar(180) NOT NULL, user_id uuid NOT NULL REFERENCES "user"(id) ON DELETE RESTRICT,
 team_id uuid NOT NULL REFERENCES competition_team(id) ON DELETE RESTRICT, application_id uuid REFERENCES team_join_application(id) ON DELETE RESTRICT,
 event_type varchar(64) NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS team_notification_inbox_event_unique ON team_notification(event_key);
CREATE INDEX IF NOT EXISTS team_notification_user_created_idx ON team_notification(user_id,created_at);


CREATE INDEX IF NOT EXISTS competition_team_captain_created_idx ON competition_team(captain_user_id,created_at,id);
CREATE INDEX IF NOT EXISTS team_application_applicant_created_idx ON team_join_application(applicant_user_id,created_at,id);
CREATE INDEX IF NOT EXISTS team_application_team_created_idx ON team_join_application(team_id,created_at,id);
CREATE INDEX IF NOT EXISTS team_membership_team_active_idx ON team_membership(team_id,status);
