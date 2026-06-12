# Migrations

当前仓库已包含以下 SQL 迁移：
- `0000_init.sql`：初始化核心表与枚举
- `0001_add_qa.sql`：问答模块基础表
- `0002_add_user_profile.sql`：个人中心扩展资料表
- `0003_add_experience_post.sql`：经验文章表
- `0004_repair_profile_and_notice.sql`：修复历史库缺失/漂移的 `user_profile` 与 `competition_notice`
- `0005_add_hall_of_fame.sql`：名人堂相关表
- `0006_optimize_competition_queries.sql`：比赛查询优化索引
- `0007_add_competition_cta_and_notice_meta.sql`：比赛 CTA 与通知元数据字段
- `0008_add_user_class_and_competition_team_size.sql`：新增用户班级字段与比赛队伍人数上限字段
- `0009_add_observability_logs.sql`：新增事件埋点与 API 报错日志表
- `0010_add_security_center.sql`：新增安全中心事件/告警/动作/回执表
- `0011_add_security_situation.sql`：新增态势感知访问日志、IP 白名单、访问策略表
- `0012_add_previous_recording_status.sql`：为 `competition_status` 枚举新增 `previous_recording` 值
- `0015_encrypt_sensitive_fields.sql`：为用户与报名成员补充敏感字段哈希/密文字段
- `0021_add_hall_of_fame_invited_status.sql`：为名人堂状态枚举新增 `invited`，支持超级管理员邀请后再填报

说明：
- 当前仓库以手写 SQL 迁移为主，并保持与 `src/lib/db/schema/index.ts` 对齐。
- 若在本地具备完整权限，可运行 `npm run db:generate` 生成/校对 drizzle 产物。
