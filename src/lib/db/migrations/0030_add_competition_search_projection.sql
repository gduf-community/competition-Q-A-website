-- Additive; no business content is overwritten or automatically published.
ALTER TABLE competition ADD COLUMN IF NOT EXISTS search_text jsonb;
CREATE OR REPLACE FUNCTION invalidate_competition_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.search_text->>'version' IS DISTINCT FROM '1'
    OR NEW.search_text #>> '{fields,title,source}' IS DISTINCT FROM NEW.title
    OR NEW.search_text #>> '{fields,category,source}' IS DISTINCT FROM NEW.category
    OR NEW.search_text #>> '{fields,department,source}' IS DISTINCT FROM NEW.department THEN
    NEW.search_text := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS competition_search_text_guard ON competition;
CREATE TRIGGER competition_search_text_guard BEFORE INSERT OR UPDATE ON competition
FOR EACH ROW EXECUTE FUNCTION invalidate_competition_search_text();
