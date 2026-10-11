ALTER TABLE question ADD COLUMN IF NOT EXISTS search_text jsonb;
CREATE OR REPLACE FUNCTION invalidate_question_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.search_text->>'version' IS DISTINCT FROM '1'
    OR NEW.search_text #>> '{fields,title,source}' IS DISTINCT FROM NEW.title
    OR NEW.search_text #>> '{fields,body,source}' IS DISTINCT FROM NEW.body THEN
    NEW.search_text := NULL;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS question_search_text_guard ON question;
CREATE TRIGGER question_search_text_guard BEFORE INSERT OR UPDATE ON question
FOR EACH ROW EXECUTE FUNCTION invalidate_question_search_text();
