-- 名人堂光荣榜：管理员维护老师授予称号与单项获奖项目（可重复执行）。
ALTER TABLE hall_of_fame_entry
  ADD COLUMN IF NOT EXISTS honor_title varchar(120),
  ADD COLUMN IF NOT EXISTS award_project varchar(255);
