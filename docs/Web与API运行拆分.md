# Web 与 API 物理拆分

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
