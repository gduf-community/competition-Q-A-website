-- These expressions match JS-normalized search_text, not the original source fields.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS competition_search_missing_idx ON competition(competition_year,id) WHERE search_text IS NULL;
CREATE INDEX IF NOT EXISTS question_search_missing_idx ON question(competition_id,id) WHERE search_text IS NULL;
CREATE INDEX IF NOT EXISTS competition_search_title_exact_idx ON competition (md5(COALESCE(search_text #>> '{fields,title,exact}', '') COLLATE "C"));
CREATE INDEX IF NOT EXISTS competition_search_category_exact_idx ON competition (md5(COALESCE(search_text #>> '{fields,category,exact}', '') COLLATE "C"));
CREATE INDEX IF NOT EXISTS competition_search_department_exact_idx ON competition (md5(COALESCE(search_text #>> '{fields,department,exact}', '') COLLATE "C"));
CREATE INDEX IF NOT EXISTS competition_search_title_fuzzy_idx ON competition USING gin ((COALESCE(search_text #>> '{fields,title,fuzzy}', '') COLLATE "C") gin_trgm_ops);
CREATE INDEX IF NOT EXISTS competition_search_category_fuzzy_idx ON competition USING gin ((COALESCE(search_text #>> '{fields,category,fuzzy}', '') COLLATE "C") gin_trgm_ops);
CREATE INDEX IF NOT EXISTS competition_search_department_fuzzy_idx ON competition USING gin ((COALESCE(search_text #>> '{fields,department,fuzzy}', '') COLLATE "C") gin_trgm_ops);
CREATE INDEX IF NOT EXISTS question_search_title_exact_idx ON question (md5(COALESCE(search_text #>> '{fields,title,exact}', '') COLLATE "C"));
CREATE INDEX IF NOT EXISTS question_search_body_exact_idx ON question (md5(COALESCE(search_text #>> '{fields,body,exact}', '') COLLATE "C"));
CREATE INDEX IF NOT EXISTS question_search_title_fuzzy_idx ON question USING gin ((COALESCE(search_text #>> '{fields,title,fuzzy}', '') COLLATE "C") gin_trgm_ops);
CREATE INDEX IF NOT EXISTS question_search_body_fuzzy_idx ON question USING gin ((COALESCE(search_text #>> '{fields,body,fuzzy}', '') COLLATE "C") gin_trgm_ops);
