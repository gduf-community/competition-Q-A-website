-- 名人堂「老师授予称号」字段退役，改由「学生编号」承载。
ALTER TABLE hall_of_fame_entry DROP COLUMN IF EXISTS honor_title;
