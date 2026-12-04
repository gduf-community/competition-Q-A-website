-- Publication revisions change in the same transaction as every contributing write.
CREATE TABLE IF NOT EXISTS public_portal_generation (
  resource varchar(32) PRIMARY KEY,
  revision bigint NOT NULL DEFAULT 0
);
INSERT INTO public_portal_generation(resource)
VALUES ('public')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bump_public_portal_generation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- One conservative publication revision avoids ordering several version locks.
  -- BEFORE STATEMENT takes this lock before modifying any contributing rows.
  UPDATE public_portal_generation SET revision = revision + 1 WHERE resource = 'public';
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS public_competition_generation ON competition;
CREATE TRIGGER public_competition_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON competition
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_award_generation ON award_certificate;
CREATE TRIGGER public_award_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON award_certificate
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_hall_generation ON hall_of_fame_entry;
CREATE TRIGGER public_hall_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON hall_of_fame_entry
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_user_generation ON "user";
CREATE TRIGGER public_user_generation BEFORE UPDATE OF name, image, college, status ON "user"
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_user_delete_generation ON "user";
CREATE TRIGGER public_user_delete_generation BEFORE DELETE OR TRUNCATE ON "user"
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_profile_generation ON user_profile;
CREATE TRIGGER public_profile_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON user_profile
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_club_generation ON club_content;
CREATE TRIGGER public_club_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON club_content
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();
DROP TRIGGER IF EXISTS public_club_contact_generation ON club_contact;
CREATE TRIGGER public_club_contact_generation BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON club_contact
FOR EACH STATEMENT EXECUTE FUNCTION bump_public_portal_generation();

CREATE INDEX IF NOT EXISTS competition_public_registration_boundary_idx
ON competition(registration_end_at) WHERE status NOT IN ('draft','archived');
CREATE INDEX IF NOT EXISTS competition_public_event_boundary_idx
ON competition(event_end_at) WHERE status NOT IN ('draft','archived');
