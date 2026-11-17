-- 奖状新增「获奖年份」字段（整形，选填）；历史上传的奖状为 NULL。
-- 上传与编辑时必填，用于「年份：XXXX」展示与后台年份筛选。

ALTER TABLE award_certificate
  ADD COLUMN IF NOT EXISTS award_year integer;
