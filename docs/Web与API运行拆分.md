# Web 与 API 物理拆分

## 私有 API 安全基线（2026-10-07）

公开入口仅为 Web。BFF 位于 Web 仓库的传输层（`src/app/api/[...path]/route.ts`与`src/lib/web-transport.ts`），使用逐路径、逐方法允许列表；未命中返回 404，不向 API 转发。公开 DTO 由 Web 的 server-only SSR 私网读取；浏览器不再代理公开 competitions/homepage/notices/published/awards/profiles/clubs/questions JSON。素材字节、官方链接和通知打开跳转为明确例外，身份/交互、私有下载、后台业务与 SSE 保留既有权限。

所有业务请求必须带 Web 在运行时创建的 `Authorization: Bearer <API_SERVICE_TOKEN>`，浏览器 Authorization 被丢弃。API proxy 在会话、地域与数据库操作前以固定长度摘要的 constant-time compare 验证凭据。缺少、错误或未配置凭据均 403；唯一例外 `/api/health`无业务数据。start 同时要求凭据是 32 随机字节的 64 位小写 hex 编码。API 用户会话/对象授权仍独立执行，服务凭据不授予用户权限。

Web 与 API 运行环境必须配置同一 `API_SERVICE_TOKEN`，仅运行时注入，不得 NEXT_PUBLIC_、提交真实值或把生产凭据提供给 fork/预览/CI。生成方式为受限本机 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`，结果通过受限部署配置传递。Web 仅持有 API_ORIGIN、服务凭据和 Web 入口配置，不持有 DB/PG、认证签名、S3/MinIO 管理凭据。两仓配对发布需要维护窗口或平台原子切换；旧 Web 不发送凭据，新 Web 依赖比赛年份聚合响应，不能混配旧版本。未执行实际生产设置或部署。

比赛 SSR 按 keyword/status/year/page 在 API 内分页查询，每页 30 条，仅渲染当前记录；年份导航来自 SQL GROUP BY 计数，Flight 不含全表。通知铃铛/弹窗使用 SSR 的最多 20 条记录。成果表单选项使用需登录、限流、每次最多 20 个 id/title 的 `GET /api/me/competition-options?keyword=...`，不提供匿名导出。

SQL 页面、组件、类型、schema/run/validate API、catalog/query/loaders/执行服务及专属测试已删除，不提供替代运维 SQL。`GET /api/admin/analytics`固定分析保留。Web 边界检查禁止 client graph 引入服务凭据及恢复 SQL；API build-api 反向门禁拒绝 SQL 路由或传递输入模块，api-inputs.json 与正式 standalone 均不包含该能力。

平台验收仍独立：API 无 public domain/port forwarding；Web 能访问 private API；外网无法直达源站；Web 无法连接 DB/MinIO。跨 Project 私网必须在真实容器验证，不能用同服务器推定；Zeabur Server Firewall 只限制 ingress，禁连需要 service/container egress policy。不得用平台公网 /api 直路由绕过 BFF。


## 本次本地安全验收

起点为 Web main@720a3978c5fb982ab4f90dc802f7429b176537a3 与 API main@793d7b473d9d5b29aa02aab35a9a25b71d4dd42f。配套 Web 本地提交 `e89c13e8ae69867cea3e1431781071ceb3cf0090` 已冻结，CI checkout 与 runtime companion 均使用该 SHA；提交未推送时不能由远程 CI 获取，不宣称远程检查通过。

| 层级 | 本地结果（Node 22.23.3 / pnpm 10.34.5） |
| --- | --- |
| 两仓 lint/边界、typecheck、production build | 通过；API 103 route / 228 输入模块，源码 231 模块、0 client graph |
| Web / API 单元 / CI 门禁 | 47 / 33 / 22 项通过 |
| PostgreSQL 18 独立 loopback 合成实例 | 50 项通过，0 跳过；含年份聚合与原排序 SQL 分页 |
| API + trusted Web + public preview HTTP | 29 项通过，0 跳过；无/假服务令牌 403、Web 公共 JSON/SQL 404、SSR 当前页30条；认证、报名、上传下载、问答、后台与 SSE 保留 |
| BFF handler / 浏览器产物规则 | 拒绝请求零上游 fetch；客户端图及 bundle 凭据规则正反例通过 |
| 文档/差异 | 只读 docs checker 与 diff check 通过 |
| 未验证事项 | 浏览器 DevTools、远程 CI、实际 provider artifact、跨 Project 网络/egress 和配对生产发布；本地 HTTP 不替代这些证据 |

## 固定职责

Browser → [Web](https://github.com/gduf-community/ai-data-competitions-ui) → [API](https://github.com/gduf-community/competition-Q-A-website) → DB / Object Storage。

Web 承担全部页面、组件、SSR、同源 BFF 和前端测试；不持有数据库、认证签名或对象存储管理凭据。API 保留认证、授权、事务、存储、后台业务与后端测试，删除全部旧页面、UI、Server Actions 和反向 UI 同步脚本。本次不改变 Schema、SQL、HTTP 契约或权限规则。

## Cleanup 冻结基线 C0

| 项目 | 冻结证据 |
| --- | --- |
| WEB_BASE_SHA | 3a8324df5acd248047f53e2ef27945c076567d5f |
| API_BASE_SHA / 最后兼容源码 | 0cff60ab53dd88b1e60fcac5f658bc7201be025a |
| Web release ref | release/106-web-3a8324df |
| API release ref | release/106-api-0cff60ab |
| Web GitHub / Zeabur deployment | 6886482331 / 6ac502dc2501bae5587e570b |
| API GitHub / Zeabur deployment | 6886172123 / 6ac4ffded96b7ba6d7cd5833 |
| Web Zeabur project / service | 6ac4ea2f5998d74f9f739bc3 / 6ac502da5998d74f9f73a7b7 |
| API Zeabur project / service | 6a05c8d794a8d7877ad348b1 / 6ac4e92ecc325b8dc5d62a28 |

2026-10-07 用户确认部署完成；GitHub deployment 的 Zeabur bot 回执为 success，分别对应上述仓库与 SHA。原 Web #105/#106 当次查询仍 open，无独立完整验收记录；#106 当前身份为[API #95](https://github.com/gduf-community/competition-Q-A-website/issues/95)。未取得 provider 实际 artifact digest、入口网络配置或分别回滚演练证据；不能用 success 回执或源码 SHA 代替这些材料。本次 cleanup 不执行生产部署或数据库操作。

## 构建与运行 C1–C10

[构建脚本](../scripts/build-api.mjs) 从 105 个 HTTP route、proxy 和响应头策略计算 234 个输入模块；保留非闭包的 seed、homepage-repository、rich-text-content-service 后，API 源码 237 个模块。删除候选均先与 keep set 对比；前端表单、列表、HTTP 客户端、SQL 导出和安全态势展示测试归 Web。

`pnpm build` 只生成 build/api/.next/standalone，`pnpm start` 只启动 API，不运行迁移。`pnpm db:migrate` 和 db:migrate:sql 指向既有手写 SQL runner；Drizzle 入口保留为 db:migrate:drizzle。迁移只由单一 release runner 显式执行，Web/API replica 重启均不写 Schema。

API start 要求 AUTH_SECRET 至少 32 字符、显式数据库配置、WEB_TRUSTED_ORIGIN，AUTH_URL/NEXT_PUBLIC_APP_URL 必须等于规范 Web origin。默认 127.0.0.1:3001，可通过 API_HOSTNAME/API_PORT 覆盖。API origin 必须由入口/网络隔离限制为可信 Web 访问，规范头校验本身不认证公网调用者。

proxy 只匹配 /api/**；健康探针独立，API 根和旧页面返回 404。接口继续使用原当前会话、有效赋权、归属、CSRF、地域、日志、安全头、缓存、上传下载与 SSE。Web SSR 读取当前 API，写后刷新，不依赖已删除的同进程 revalidatePath。

[永久 guard](../scripts/check-boundaries.mjs) 拒绝页面、UI 目录、client/Server Action 指令、Web-only 依赖及未解析导入；构建也拒绝客户端/Action 输入。CI 只打包 API standalone，不运行旧全栈构建。

## 验证与后续 C11–C13

按 [CI](./CI与Zeabur发布.md) 执行 lint/typecheck/test/build、隔离 test:db、API 单独 test:http 和 TEST_WEB_DIRECTORY 双进程 HTTP 回归。双仓回归应覆盖认证、报名、竞赛、问答、资料、管理、SSE 和上传下载；浏览器/生产入口与回滚材料分别记录。

2026-10-07 cleanup 本地验证（Node.js 22.23.3 / pnpm 10.34.5）：

| 层级 | 结果 |
| --- | --- |
| 两仓冻结安装 | 通过 |
| API lint / typecheck / build | 通过；237 源码模块、0 client graph、105 HTTP route |
| API 权限 / 单元 / CI 规则 | 通过；38 单元，21 CI 规则含跨 runtime 导入反例 |
| 隔离 PostgreSQL 16 | 51 项通过；合成 loopback 数据库，无生产连接 |
| API 单独 HTTP | 19 项通过，8 项 Web 专项跳过；根与旧页面均 404 |
| API + trusted Web + public preview HTTP | 27 项通过，0 跳过；含会话、报名、问答、管理、SSE、上传下载和 API 停机 |
| Web lint / typecheck / test / build | 通过；44 项前端与传输回归 |
| 文档 / diff | 127 Markdown、129 可达文档与素材、0 页面、105 API、34 SQL；diff 格式通过 |

用户要求环境不同无需补充浏览器检查，本次不宣称新增浏览器验收。远程 CI、cleanup 后生产部署、实际 provider digest、入口和独立回滚演练未由本地测试替代。

build:api/start:api 暂作默认命令 alias。C13 在 cleanup 稳定一个发布周期后移除；此处不提前宣称该发布周期已完成。

拆分前全部历史实现与验证记录见[历史快照](./archive/records/Web与API运行拆分-物理拆分前.md)，现行安全传输与发布细节见[公共边界](./公开门户运行边界.md)。
