-- Per-field provenance; original rows and append-only audit remain the history source.
ALTER TABLE official_award_member ADD COLUMN IF NOT EXISTS snapshot_sources_json jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION official_award_preserve_fact_origin() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Official award facts must be voided' USING ERRCODE = '23514';
  END IF;
  IF (NEW.competition_id, NEW.origin_batch_id, NEW.award_title_raw, NEW.level_raw, NEW.confirmed_at)
     IS DISTINCT FROM
     (OLD.competition_id, OLD.origin_batch_id, OLD.award_title_raw, OLD.level_raw, OLD.confirmed_at) THEN
    RAISE EXCEPTION 'Official award origin is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS official_award_fact_origin_immutable ON official_award;
CREATE TRIGGER official_award_fact_origin_immutable BEFORE UPDATE OR DELETE ON official_award
FOR EACH ROW EXECUTE FUNCTION official_award_preserve_fact_origin();
