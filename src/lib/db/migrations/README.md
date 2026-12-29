# 数据库迁移目录说明

## 报名时间事实（#152，生产未执行）

| 增量 | 作用 |
| --- | --- |
| `0052_analytics_time_facts.sql` | 报名窗口版本、入口公开凭证与审核事件顺序。仅扩展 Schema，保留旧审计 |

## 用户脱敏邮箱检索（2026-12-04，生产未执行）

| 文件 | 行为 |
| --- | --- |
| `0045_user_email_masked.sql` | [user.email_masked可空显示检索投影](./0045_user_email_masked.sql)，不解密或改写历史邮箱 |

开发、CI及未来生产先应用该增量再发布API；历史密文由获准的 `personal-data:backfill` 使用原应用密钥补齐投影。回填前只有缺投影行走批量回退，不漏原脱敏检索结果；不把投影用于认证。无新增密钥/环境变量；回退应用时保留列和密文数据，不能回放整个SQL目录。部署连接、账本及回退见[迁移手册](../../../../docs/生产数据库迁移与回滚手册.md)。

## 2026-12-04 性能增量（生产未执行）

| 文件 | 行为 |
| --- | --- |
| `0044_public_portal_generations.sql` | 公开事务版本与到期边界索引 |
| `0045_user_email_masked.sql` | 用户脱敏邮箱检索投影 |
| `0046_public_search_indexes.sql` | 归一化搜索表达式索引 |
| `0047_rich_text_asset_projection.sql` | 不可变正文的图片引用投影 |
| `0049_access_policy_cache_leases.sql` | 策略持久读租约与写入等待触发器 |

0048 规则处理器单独登记如下。按实际账本仅应用所需增量，禁止向历史生产库重放全目录。结构先于新应用，存量引用回填独立显式执行；回退保留新增存储。运行与回退边界见[服务器说明](../../../../docs/服务器迁移说明.md)。

既有照片流程还包括 `0041_backfill_hall_initial_photo_requests.sql`、`0042_hall_photo_request_restore_snapshot.sql`、`0043_hall_photo_request_kind.sql`：分别补录历史首次申请、保留撤销恢复快照、固定申请类型并回填已有 active 待审申请。源码登记不代表生产已应用；按实际账本逐文件迁移，应用回退保留字段和数据，见[服务器说明](../../../../docs/服务器迁移说明.md)。

| 既有增量 | 行为 |
| --- | --- |
| `0041_backfill_hall_initial_photo_requests.sql` | 幂等补录历史首次照片申请 |
| `0042_hall_photo_request_restore_snapshot.sql` | 保留误通过撤销的恢复快照 |
| `0043_hall_photo_request_kind.sql` | 固定申请类型并回填 active 待审申请 |
| `0056_hall_of_fame_member_number.sql` | 新增可空的学生编号，上线新 API 前应用 |
| `0057_competition_min_team_size.sql` | 组队报名按比赛配置的最少人数，默认 2，可设 1 允许单人成队 |
| `0058_drop_hall_of_fame_honor_title.sql` | 退役名人堂「老师授予称号」列，改由学生编号承载 |
| `0059_notice_last_operator_kind.sql` | 为通知表新增 `updated_by_kind`（`user`/`system`/`unknown`）列及检查约束，区分系统任务与历史未知 |
| `0060_site_team.sql` | 网站团队公开账号绑定与独立的咨询会话类型，默认无绑定，私聊默认关闭 |
| `0061_teacher_role.sql` | 为 user_role 增加 teacher_user，独立提交后再使用新枚举值 |
| `0062_teacher_registrations.sql` | 将已明确标记为教师、只持有注册默认学生角色的账号转为教师。保留人工授权和身份不明确的账号 |
| `0055_messaging.sql` | 增加队长新咨询开关与私聊六表，回退保留密文、密钥与审计 |
| `0054_team_registration_draft.sql` | 新增可空的队伍报名草稿密文列，保留旧队伍及申请，无需回填 |
| `0053_verified_team_participants.sql` | 以冻结的学生账号来源和正式成员引用核算参赛人，保留手填与来源缺失的记录 |
| `0052_verified_team_registrations.sql` | 为报名及成员增加可空队伍、版本、来源和身份关联，保留历史手填记录 |
| `0051_team_enrollment.sql` | 队伍、入队申请、正式成员、动作、回执和私有站内通知，先于 0052 应用 |
| `0050_hall_of_fame_honor_details.sql` | 新增可空的老师授予称号和单项获奖项目，上线新 API 前应用 |

2026-11-27 按当前源码补齐照片申请迁移登记，共 54 份 SQL。交付迁移与对应 Schema/管理仓储映射，没有执行生产迁移；生产应用状态须核验实际账本及 Schema。

## 0038/0039 名人堂数据模型（2026-11-16）

`0038_hall_of_fame_expand.sql` 增加成员等级/身份/展示快照、`hall_of_fame_milestone`、`hall_of_fame_photo_request`、`hall_of_fame_audit_log`、约束/索引和审计不可变触发器，可重复执行；**不建** `user_id` 唯一索引，也不回填历史等级/照片/同意时间。`0039_hall_of_fame_unique_user.sql` 先检测重复 `user_id`，有重复即 `RAISE EXCEPTION`（P0001）并回滚，修复后重跑才建唯一索引。

| 文件 | 作用 |
| --- | --- |
| `0038_hall_of_fame_expand.sql` | 成员扩展字段、履历/照片申请/审计表、约束/索引/触发器 |
| `0039_hall_of_fame_unique_user.sql` | 重复检测后建 `hall_of_fame_entry_user_unique` |

只读预检在 `preflight/` 子目录（`hall_of_fame_duplicate_user.sql`、`hall_of_fame_missing_fields.sql`）；runner 和 `check-docs` 只处理顶层 `.sql`，预检需人工执行。`MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS=true` 不能跳过 0039 的重复检查。回退保留新表/列/触发器/数据，禁止 DROP；生产未执行。

## 个人奖状分类增量（2026-10-28）

| 文件 | 个人奖状分类增量 |
| --- | --- |
| `0037_add_award_scope.sql` | 范围列及历史空奖级默认值 |
| `0038_add_award_scope_required.sql` | 范围默认值与非空约束 |
| `0039_add_award_level_text.sql` | 展示文案与明确前缀分类回填，保留原文 |
| `0040_add_award_year.sql` | 获奖年份；历史NULL |

2026-10-28 个人奖状分类（API #159 / Web #158，追踪 #170）：新增 `0037_add_award_scope.sql`、`0038_add_award_scope_required.sql`、`0039_add_award_level_text.sql`、`0040_add_award_year.sql`。按该顺序显式应用所需增量；0039拆分明确范围前缀并保留原奖级文案，未知奖级不折算；历史年份NULL。生产未执行；先数据库/API后Web，回退保留字段与数据。完整发布边界见[迁移说明](../../../../docs/服务器迁移说明.md)。

| 文件 | 既有个人奖状成员迁移 |
| --- | --- |
| `0035_add_award_certificate_members.sql` | [成员关联表、外键及索引](./0035_add_award_certificate_members.sql) |
| `0036_add_award_certificate_member_status.sql` | [核验状态、来源、核验/移除时间及部分唯一索引](./0036_add_award_certificate_member_status.sql)；必须在0035后，包含历史 source/status/updated_at 回填，不能当作只读检查或无副作用重放 |

发布仅按[生产迁移与回滚手册](../../../../docs/生产数据库迁移与回滚手册.md)核对目标后显式执行需要的文件，不重放历史全目录；回退保留成员表、状态、索引及数据。

| 文件 | 2026-10-21 新增 |
| --- | --- |
| `0033_official_awards.sql` | [七张官方获奖表、复合外键、私有来源/不可变审计](./0033_official_awards.sql)；扩展迁移，可重放，生产未执行 |
| `0034_official_award_resolution.sql` | [成员逐字段来源、正式奖项原文与软撤销保护](./0034_official_award_resolution.sql)；扩展迁移，可重放，生产未执行 |

2026-10-21 阶段共 42 份 SQL。官方来源、已引用报名/revision 与事实使用 RESTRICT；来源不可覆盖/删除。回退只回退应用，保留七表、新列、保护触发器、数据和受控密钥，不删除历史。导入不写正式获奖表，人工确认后才写正式事实，操作与恢复见[导入文档](../../../../docs/官方获奖导入.md)。start 不迁移，单一 runner 显式 db:migrate。

| 文件 | 2026-10-17 新增 |
| --- | --- |
| `0032_ip_geo_mapping.sql` | [IP唯一映射和持久每日预算](./0032_ip_geo_mapping.sql)；当前共40份SQL；已应用历史保留，本次不执行 |

2026-10-19 定向撤回腾讯 IP 补全与专用周调度，恢复本地 GeoLite2/CIDR 和既有日志快照解析。保留 `0032_ip_geo_mapping.sql`、`ip_geo_mapping` / `ip_geo_daily_budget` 的 schema、已应用迁移历史与数据；应用不再读写两张表。本次无需迁移，禁止重放全量迁移或删除表/数据；平台停止独立 worker 后发布，API 仍用 `pnpm start`。

| 文件 | 本次新增 |
| --- | --- |
| `0031_club_workflow_migration_ledger.sql` | [受控社团状态迁移 ledger](./0031_club_workflow_migration_ledger.sql)，不自动改变业务数据 |


2026-10-11 社团兼容迁移：新增 `0030_club_content_revision.sql`，合并比赛/问答搜索投影后共 39 份 SQL。revision 从 1 回填、保存/状态动作递增，创建命令哈希及审计前后版本留存。仅更改 Schema，不自动迁移旧审核状态或补封面。由单一 release runner 显式执行；本地合成库已重放两遍，生产尚未执行。回退保留新列与新对象，回到支持直接发布及 revision 的兼容版本；禁止回到旧审核写入口。旧 pending/rejected 的受控转换由 #74 工具执行。


最后更新：2026-11-16

## 当前基线

本轮追加 [0030_add_competition_search_projection.sql](./0030_add_competition_search_projection.sql)：一个比赛搜索 JSONB 比较投影及 source 失效守卫；不回写业务原文，不自动发布。迁移后 `pnpm search:backfill` 分批补齐存量/SQL 导入，应用写入同步更新；未完成时新搜索503，legacy列表可用。开发/生产均需结构迁移，本轮没有生产执行确认。回退读路径时保留列/trigger，避免紧急删列。

- 报名时间增量见 [0052_analytics_time_facts.sql](./0052_analytics_time_facts.sql)。按账本顺序发布，保留窗口与更正历史。
- 当前最新 SQL 为 [0062_teacher_registrations.sql](./0062_teacher_registrations.sql)，当前源码共 75 份 SQL。
- 0050 为名人堂条目增加可空的老师授予称号与单项获奖项目。发布新 API 前按账本应用，历史条目无需补填。应用回退时保留新增列。
- 生产服务器状态：2026-09-14人工确认的旧33份SQL已迁移；0038/0039 及后续新增文件尚无本次生产执行确认。事实以[服务器记录](../../../../docs/服务器迁移说明.md)为准。
- 本目录以手写 PostgreSQL SQL 为主，并与 `src/lib/db/schema/index.ts` 保持一致。

0029 仅补齐代码中已有的 supervisor 枚举，不给任何账号赋权。0014 修改不撤销已持久化的业务授权；来源审查由维护者完成。

## 迁移清单

| 文件 | 作用 |
|:---|:---|
| `0030_add_competition_search_projection.sql` | JS Unicode 比较投影、原文变更失效守卫；需分批回填 |
| `0030_club_content_revision.sql` | [兼容 revision/创建命令哈希/审计版本](./0030_club_content_revision.sql)，不改变旧审核状态 |
| `0000_init.sql` | 初始化核心表与枚举 |
| `0001_add_qa.sql` | 问答模块基础表 |
| `0002_add_user_profile.sql` | 个人中心扩展资料表 |
| `0003_add_experience_post.sql` | 经验文章表 |
| `0004_repair_profile_and_notice.sql` | 修复历史库缺失或漂移的个人资料与通知结构 |
| `0005_add_hall_of_fame.sql` | 名人堂相关表 |
| `0006_optimize_competition_queries.sql` | 比赛查询优化索引 |
| `0007_add_competition_cta_and_notice_meta.sql` | 比赛 CTA 与通知元数据字段 |
| `0008_add_user_class_and_competition_team_size.sql` | 用户班级与比赛队伍人数上限 |
| `0008_allow_global_notice_without_competition.sql` | 允许全站通知不绑定比赛 |
| `0009_add_competition_max_advisors.sql` | 比赛指导老师人数上限 |
| `0009_add_observability_logs.sql` | 事件埋点与 API 报错日志 |
| `0010_add_security_center.sql` | 安全中心事件、告警、动作与回执 |
| `0011_add_security_situation.sql` | 访问日志、IP 白名单与访问策略 |
| `0012_add_previous_recording_status.sql` | 比赛状态增加 `previous_recording` |
| `0013_add_security_admin_role.sql` | 增加 `security_admin` 角色 |
| `0014_0_commit_admin_role_values.sql` | 冷启动时先提交新增角色枚举，避免原 0014 在同一事务内使用新值失败 |
| `0014_expand_admin_roles.sql` | 扩展后台角色、作用域与到期时间；API #50 停止重放时自动将 content_editor 提权为 business_admin |
| `0015_encrypt_sensitive_fields.sql` | 敏感字段哈希和密文列 |
| `0016_add_award_showcase.sql` | 奖状展示相关表 |
| `0017_add_admin_search.sql` | 后台搜索能力 |
| `0018_award_showcase_image_variants.sql` | 奖状图片变体字段 |
| `0019_add_competition_year_and_recognition.sql` | 比赛年份与认定字段 |
| `0020_add_rich_text_storage_keys.sql` | 富文本资源存储 key |
| `0020_add_school_and_national_recognition.sql` | 校级和国家级认定字段 |
| `0021_add_hall_of_fame_invited_status.sql` | 名人堂状态增加 `invited` |
| `0022_add_competition_sub_tracks.sql` | 比赛子赛道数组字段 |
| `0023_allow_multi_sub_track_registrations.sql` | 允许同一用户按不同子赛道分别报名 |
| `0024_use_sequence_for_registration_no.sql` | 使用数据库序列生成报名编号 |
| `0025_add_club_module.sql` | 社团内容、联系方式和操作日志 |
| `0025_add_notice_read_state.sql` | 通知已读状态 |
| `0026_add_competition_advisors_required.sql` | 指导老师必填开关 |
| `0027_generalize_role_assignment_for_club.sql` | 为统一角色分配增加 `club_admin`、`club` 作用域和 `club_slug` |
| `0028_migrate_club_admin_bindings.sql` | 将旧社团管理员绑定迁入 `role_assignment` 并删除旧表 |
| `0029_add_existing_supervisor_role.sql` | 补齐现有督导枚举，无赋权或回填 |

## 命名与顺序约束

- 历史上存在重复数字前缀：`0008_*`、`0009_*`、`0020_*`、`0025_*`。这些文件都有效，必须按完整文件名排序和核对。
- `0027` 与 `0028` 不可合并到同一事务：PostgreSQL 在提交前不能使用本事务中新加入的枚举值。
- `0014_0_commit_admin_role_values.sql` 必须先于原 `0014_expand_admin_roles.sql` 独立提交。2026-10-02 独立 PostgreSQL 16 冷启动回归复现原文件的 `55P04`；新增前置文件修复，不重写历史 SQL。已升级库重放为幂等操作，最新编号基线仍为 0028；生产是否重放本文件须另行核对。
- `0000_init.sql` 在新版多子赛道唯一索引已存在时会跳过旧的单赛道索引，避免重放导致约束倒退。

## 执行方式

- 生产启动命令 `pnpm start` 仅启动 API，不执行迁移；`pnpm db:migrate` 默认只读状态检查，release runner 须显式指定 `MIGRATION_DATABASE_URL` 和 `--apply` 执行增量。
- 可单独运行 `pnpm run db:migrate:sql` 执行同一脚本。
- 脚本按完整文件名排序，每份 SQL 与 `public.schema_migration` 中的成功标记同事务提交；同库会话锁拒绝并发执行，已应用文件的校验和变化、缺失或历史位置插入均阻断。SQL 必须支持单事务执行，不得自行提交事务；LF/CRLF 统一为 LF 后计算 SHA-256。
- 账本记录每次尝试及失败 SQLSTATE，不保存 SQL 正文。成功版本有唯一约束；中断事务在旧会话结束后登记 interrupted，再安全重试；已提交但确认响应丢失的成功记录不会重放。
- 历史库拒绝直接 apply。先用 `--manifest` 离线生成候选清单，人工核实实际 Schema 与历史缺口后，以 `--baseline <核准清单>` 原子登记完整排序前缀，只记账、不执行历史 SQL。生产接管尚未执行，步骤见[迁移手册](../../../../docs/生产数据库迁移与回滚手册.md)。
- `pnpm run db:generate` 用于生成或校对 Drizzle 产物，不等于生产迁移已执行。

## 失败处理

- 目录读取、连接和 SQL 执行错误都会导致非零退出。
- `MIGRATION_ALLOW_EXISTING_OBJECT_CONFLICTS=true` 已退役，脚本直接拒绝。不能把重复对象冲突或幂等 SQL 当作已完整应用的证据。
- 失败尝试保留，成功历史不可通过改文件或删账本覆盖。修复尚未成功的增量后可重试；已成功文件须以新的增量修订。连接丢失而未能记失败时保留 running，下次持锁后按实际原子提交结果恢复。

| 新增迁移 | 说明 |
| --- | --- |
| `0030_add_competition_search_projection.sql` | 比赛比较投影与source守卫，需search:backfill |
| `0031_add_question_search_projection.sql` | 问答比较投影与source守卫，需search:backfill |

当前start不迁移；单一release runner显式执行db:migrate。两表旧数据与SQL seed/import后须运行search:backfill，本轮未执行生产。


## 0037 用户会话版本（2026-10-26）

[0037_user_session_version.sql](./0037_user_session_version.sql) 仅增加非空、默认 0 的 `user.session_version`，可重复执行。密码重置原事务递增此值，旧 Cookie 在各入口失效。不迁移学号、教师身份或密钥。生产尚未执行；发布只对照实际 Schema 应用这一份增量，不重放恢复库全目录。回退保留列与递增值，应用仍须校验会话版本，参见[迁移手册](../../../../docs/生产数据库迁移与回滚手册.md)。


| 增量迁移 | 作用与当前事实 |
| --- | --- |
| `0035_add_award_certificate_members.sql` | main 已有的奖状成员表；本次不新增业务行为，生产执行状态另核 |
| `0036_add_award_certificate_member_status.sql` | main 已有的成员 pending/verified/removed 与核验审计；本次不变更 |
| `0037_user_session_version.sql` | 本次新增用户会话版本；生产未执行 |

## 0048 安全规则增量处理（2026-12-04）

| 增量迁移 | 作用 |
| --- | --- |
| `0048_security_rule_processing.sql` | 事件/动作待处理标记、到期目标与处理索引 |

[0048_security_rule_processing.sql](./0048_security_rule_processing.sql)为事件/动作增加可重试处理标记，新增 `security_rule_target` 窗口到期队列和待处理索引。迁移将既有 10 分钟/30 分钟窗口外行标记已处理，不删除事件或动作；窗口内行仍由处理器生成告警。先按实际 Schema 和账本显式应用增量，再发布从 instrumentation 启动处理器的 API；启动仍不迁移。回退保留表、列与已生成告警，不重放历史目录；旧应用若恢复 GET 计算，应先停止新处理器实例，避免两套引擎同时写入。当前仅隔离 PostgreSQL 合成库通过，生产未执行。运行边界见[安全中心](../../../../docs/modules/安全中心.md)。

## 0051 参赛身份与修订快照

| 文件 | 影响 |
| --- | --- |
| `0051_analytics_participants.sql` | 用户注册来源、正式提交的学生关系、修订投影触发器、只读预览与批次回填、身份纠正审计 |

从目标账本核对该增量，先迁移再发布读写应用。历史账号默认 unknown，不在启动时回填。应用回退保留新增结构和证据，旧版本新写入缺少身份来源时标未知。生产未执行。
