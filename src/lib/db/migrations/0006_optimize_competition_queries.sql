-- 竞赛详情与首页查询优化索引（幂等）

-- 详情页 FAQ / 附件读取
CREATE INDEX IF NOT EXISTS competition_faq_competition_idx
  ON competition_faq (competition_id);

CREATE INDEX IF NOT EXISTS competition_faq_competition_display_idx
  ON competition_faq (competition_id, display_order, created_at);

CREATE INDEX IF NOT EXISTS competition_attachment_competition_idx
  ON competition_attachment (competition_id);

CREATE INDEX IF NOT EXISTS competition_attachment_competition_created_idx
  ON competition_attachment (competition_id, created_at DESC);

-- 首页公告读取：按发布状态与更新时间倒序
CREATE INDEX IF NOT EXISTS competition_notice_status_updated_idx
  ON competition_notice (status, updated_at DESC);

-- 我的报名页：按 applicant 过滤并按更新时间排序
CREATE INDEX IF NOT EXISTS registration_applicant_idx
  ON registration (applicant_user_id);

CREATE INDEX IF NOT EXISTS registration_applicant_updated_idx
  ON registration (applicant_user_id, updated_at DESC);

-- 竞赛问答摘要：按竞赛 + 置顶 + 创建时间排序
CREATE INDEX IF NOT EXISTS question_competition_pinned_created_idx
  ON question (competition_id, is_pinned, created_at DESC);
