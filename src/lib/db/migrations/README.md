# Migrations

## 2026-06-13 New Migrations

- `0023_allow_multi_sub_track_registrations.sql`
  - Allow one applicant to keep active registrations for different sub tracks in the same competition.
- `0024_use_sequence_for_registration_no.sql`
  - Use a PostgreSQL sequence for `registration_no` generation instead of `count(*) + 1`.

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
- `0008_allow_global_notice_without_competition.sql`：允许全站通知不绑定单个比赛
- `0009_add_observability_logs.sql`：新增事件埋点与 API 报错日志表
- `0010_add_security_center.sql`：新增安全中心事件、告警、动作、回执表
- `0011_add_security_situation.sql`：新增态势感知访问日志、IP 白名单、访问策略表
- `0012_add_previous_recording_status.sql`：为 `competition_status` 枚举新增 `previous_recording`
- `0013_add_security_admin_role.sql`：新增 `security_admin` 角色
- `0014_expand_admin_roles.sql`：扩展后台角色、作用域与到期时间
- `0015_encrypt_sensitive_fields.sql`：为用户与报名成员补充敏感字段哈希/密文字段
- `0016_add_award_showcase.sql`：新增奖状展示相关表
- `0017_add_admin_search.sql`：新增后台搜索能力
- `0018_award_showcase_image_variants.sql`：新增奖状图片变体字段
- `0019_add_competition_year_and_recognition.sql`：新增比赛年份与认定字段
- `0020_add_rich_text_storage_keys.sql`：新增富文本资源存储 key
- `0020_add_school_and_national_recognition.sql`：新增校级/国家级认定字段
- `0021_add_hall_of_fame_invited_status.sql`：为名人堂状态枚举新增 `invited`
- `0022_add_competition_sub_tracks.sql`：为比赛增加子赛道数组字段
- `0023_allow_multi_sub_track_registrations.sql`：允许同一用户按不同子赛道分别报名
- `0024_use_sequence_for_registration_no.sql`：使用数据库序列生成报名编号
- `0025_add_notice_read_state.sql`：新增登录用户的通知已读状态表

说明：

- 当前仓库以手写 SQL 迁移为主，并保持与 `src/lib/db/schema/index.ts` 对齐。
- 仓库历史上存在重复编号文件名，如 `0008_*` 与 `0020_*`；它们都是有效迁移文件，不能因为编号重复而省略维护。
- 截至当前，服务器迁移状态请以 `docs/服务器迁移说明.md` 为准；如果新增 SQL，必须同步更新这两处文档。
- 若在本地具备完整权限，可运行 `npm run db:generate` 生成/校对 drizzle 产物。
- `npm run db:migrate:sql` 现在遇到目录读取、数据库连接或 SQL 执行错误会以非零状态退出；`npm start` 因此不会在迁移失败后继续启动应用。
- 历史数据库若已经人工确认包含对应对象，可在单次基线处理时显式设置 `MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS=true`，仅跳过 PostgreSQL 的重复表/关系、重复对象和重复列冲突。该开关会跳过发生冲突的整份 SQL，必须先核对该文件其余语句均已生效，不能作为生产常驻配置。
- `0000_init.sql` 的旧报名唯一索引会在 `0023` 的“比赛 + 用户 + 子赛道”新版索引已存在时跳过，保证历史迁移重放不会把已升级数据库降回单赛道约束；新数据库仍按 `0000` → `0023` 顺序正常升级。
