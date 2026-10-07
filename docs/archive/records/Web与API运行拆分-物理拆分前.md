# 物理拆分前历史快照

冻结于 API 0cff60ab53dd88b1e60fcac5f658bc7201be025a。本文保留当时表述及验证记录，现行职责见[运行拆分](../../Web与API运行拆分.md)。

# Web 与 API 运行拆分

当前基线：2026-10-06，#98 收束 PR #42。唯一 Web 是 ai-data-competitions-ui，可信 API 是本仓库；新范围见[协作索引](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/docs/%E5%85%AC%E5%BC%80%E5%8D%8F%E4%BD%9C%E4%B8%8E%E4%BB%BB%E5%8A%A1%E6%8B%86%E5%88%86.md)。以下 #79–#82 为原始实现与测试历史记录，原 #83–#86 后续安排已由 #99/#103–#106 替代。

## API 产物与兼容

[build-api.mjs](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/scripts/build-api.mjs) 从全部 src/app/api/**/route.ts、现 proxy 和响应头策略计算完整 TypeScript 依赖图，在固定忽略目录 build/api 生成独立 Next.js 16 应用，再构建 standalone。保留 Auth.js、有效赋权、服务、事务、SQL 和对象访问原实现；拒绝页面、组件或旧 Action 进入 API 图。生成 api-inputs.json 包含每个原 HTTP 路径和实际输入文件，不复制 .env、生产配置或学生数据。API 继续保持原 HTTP 路径，原全栈及旧 Action 尚可回退并调用同一业务实现。

`pnpm build:api` 不执行迁移；`pnpm start:api` 只启动新 API，要求显式数据库配置及 32 字符以上 AUTH_SECRET，拒绝 demo。默认 loopback 127.0.0.1:3001，API_HOSTNAME/API_PORT 可覆盖；生产只允许可信网关访问 origin，不能直接暴露内部端口。

standalone 整个目录是发布单元，入口为其中 build/api/server.js；Next 原生宿主管理请求与进程终止。启动脚本转发 SIGINT/SIGTERM 并传播失败，停止进程后不复用连接池。GeoIP 文件按既有相对路径带入私有产物，其版本/许可沿现策略，不引入新的素材公开权限。

## 迁移、健康与发布

迁移仍使用已有受控 `pnpm db:migrate:sql` 流程，只由单一 release runner 执行；Web 和 API replica 的启动均不应并发迁移。同仓过渡时期旧 `pnpm start` 仍会执行迁移，部署双单元时不能同时使用它。新 API 不更换 Schema，也不重复业务规则。

`GET /api/health` 是无业务信息的存活探针，`?ready=1` 执行数据库 select 1，失败为 503，只返回状态且禁缓存。基础探针跳过地域判定，不授予任何其他路径权限；数据库连接超时沿当前 PG_CONNECTION_TIMEOUT_MS。探针不是报名、邮件、存储或业务验收。

配置来自 API 运行环境，构建无生产连接。发布保持维护者手动检查/晋级，不因创建独立产物更改 production 或 Zeabur。#84 负责两个精确版本的部署、连接池总量、独立回滚和同条件内存/CPU/延迟实测；#85 再迁仓。UI 改动不应触发 API 重新部署。

## 验证与依赖

#66 的完整契约清单与 #72/#73/#74 的网关、Web 边界、可信发布共享基础仍需集成；API 清单中的 route-defined 不表示公开资格，必须按现 handler 的字段/权限核对，不能自动把非 admin/me API 公开。所有读写继续通过现 Guard/服务和对象授权。

[API staging 回归](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/tests/ci/api-runtime.test.mjs) 验证全入口保留、依赖范围、无环境文件和 stale 清理。本轮已执行 38 项 PostgreSQL 回归及独立 API 的 11 项真实 HTTP 回归，覆盖旧会话撤权、报名事务、安全头、来源、CSRF、下载和 SSE。Node 22.23.3/pnpm 10.34.5 下 API standalone 构建、质量/类型/31 项单元及 14 项 CI 回归通过；产物 156 个依赖链接均在内部，11 项 HTTP 包含撤权/禁用、报名、来源/CSRF、下载、SSE 与健康。Windows 递归复制 fs.cpSync 曾触发原生进程崩溃，改为逐文件复制后构建与 HTTP 通过。产物含平台相关依赖，Zeabur 使用 Linux 自行构建，不能直接部署 Windows 产物。浏览器、远程 CI、双 project 和生产尚未验证。

环境影响：开发/CI 新增 API 构建与启动入口；未来 API deployment 使用相同后端变量加 API_HOSTNAME/API_PORT；生产分支、平台配置、数据库与对象存储本轮不改变。旧应用和新 API 连接池在双运行阶段分别存在，必须将总连接数计入资源验收。

返回[文档入口](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/docs/README.md) · [工程与发布](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/docs/modules/%E5%B7%A5%E7%A8%8B%E4%B8%8E%E5%8F%91%E5%B8%83.md)

负责人确认（2026-10-05）：部署使用 Zeabur 同服务器的两个独立 project；#86 不再要求外迁到第二台机器。按 #84/#85 验证和切换两个 project，报告同服务器总成本，不宣称释放服务器资源。

## #80 HTTP 与旧入口契约（2026-10-05）

| 功能 | HTTP / 旧 Action | 共同事实源与差异 |
| --- | --- | --- |
| 报名提交 | POST /api/applications / submitApplicationAction | applicationSubmissionSchema、submitApplicationService；身份由服务端会话提供；namespace applications:submit，6/min |
| 个人报名读取/回改/撤回 | /api/me/applications/**、PUT /api/applications/[id]、POST /withdraw | 复用现本人/成员 DTO、事务锁、当前状态与下载归属；没有新增写 Action |
| 单条/批量审核 | POST /api/admin/applications/[id]/review、POST /api/admin/applications / review/bulkReview Actions | applicationReviewSchema / bulkApplicationReviewSchema、原服务；同 namespace applications:review / bulk-review，30/10 per min；批量逐记录事务、保留部分成功 |
| 提问 | POST /api/questions（保留 question envelope）/ askQuestionAction | 转到 executeQuestionCommand；Schema、身份、roles 和 questions:ask 10/min 完全共享 |
| 回答/评论/采纳/治理/删除 | POST /api/questions/commands / 对应 questions Actions | operation 判别契约；同服务、相同对象归属与次角色；回答20/min、评论30/min，删除继续要求治理权限 |
| 问答读取 | GET /api/questions、/[id] | 列表数据库分页，隐藏/草稿过滤；详情要求真实 competitionId 匹配，不信任路径标签 |
| 登录/会话/退出 | /api/auth/**、/api/me/session | Auth.js 保持 Cookie/回调，当前赋权重建；撤权/禁用旧 JWT 的原 HTTP 回归继续通过 |
| 上传/下载/导出 | /api/uploads、/api/admin/applications/export | 原类型/大小/对象/比赛权限与 CSV 中和；不新建替代入口，原边界风险见模块文档 |
| 流式安全态势 | /api/admin/security/situation/live | 原 SSE 权限、no-transform、取消语义；不套 JSON envelope |
| 管理搜索 | /api/admin/search | 沿 #28/#29/#50 的现有解析/分页/SQL过滤；本次不复制搜索规则或返回整表 |

问答请求中的 actor、authorId、role、roles、status 等不进入写入身份；Action 和 HTTP 都传完整服务端角色与比赛范围。并发采纳锁定问题行，回答创建在事务内重新核对开放状态；回答与计数写入失败一起回滚。HTTP 未知错误只返回固定文案。

跨部署失效选择**每次读取当前数据**：API 问答读取返回 private no-store；真实 Web 的 SSR fetch 必须 cache:no-store，页面动态渲染，客户端写成功后 router.refresh，失败清空旧内容并显示错误。没有共享缓存或异步失效队列，因此无消息送达/重试窗口；本地 revalidatePath 仅为旧应用兼容。#81/#82 必须用实际 Web 验证隐藏/撤回/失败后的行为，不能据本章宣布外站已完成。

旧应用和 API 并行接收写请求时，生产必须配置相同 Upstash 限流存储；namespace 相同并不能使两个内存 Map 自动共享。单进程本机合成测试不声称验证外部 Redis。#84 负责真实平台配置及跨进程额度；同源 Cookie/CSRF/回调和网关传输还需沿 #72 的共享基础在实际双部署验证。

本轮固定 Node22.23.3/pnpm10.34.5：类型、31单元、14CI、40数据库、独立 API build 与13真实HTTP回归通过。未使用生产数据，未部署。#79 精确版本 2f0cfab 的远程 CI 全部通过（run 37307419206）；#80 远程 CI 与浏览器另记。

旧全栈 build 及14项真实HTTP/Action回归通过；真实 Next-Action 请求验证回答成功、错比赛与关闭后拒绝，和新HTTP调用同一命令。API模式跳过仅适用旧页面的Action测试。

## #81 学生 Web 接管与 HTTP 消费（2026-10-05）

真实 Web 已迁入负责人指定的 F:\competition-Q-A-website-ui（远端 gduf-community/ai-data-competitions-ui）。保留原 Git 历史，从其 main 创建独立 PR；私有 API 配套 PR 叠在 #80，并普通合并 #66–#68 已有契约/摘要/首页成果。跨仓库以精确版本和 PR 相互关联，不能设置不存在的跨仓库 Git base。

首批包括首页、公开比赛/社团/成果/人物、认证页面、报名和个人资料/报名/成果/经验。Web 只复制实际页面依赖闭包、纯 DTO、常量、即时校验和展示能力；不含数据库、原 Action、认证服务端实现或对象存储管理。next-auth/react 仅作为既有 HTTP 登录/退出客户端。问答互动与管理/社团工作台分别由 #82/#83 承接，旧全栈继续提供兼容入口。

新增学生读取：GET /api/me/applications/[id] 返回当前身份可见详情、状态记录和仅 owner 的 editData；GET /api/me/award-certificates、GET /api/me/hall-of-fame 返回本人明确 DTO。会话、本人资料和经验继续复用原 HTTP。前端不传 actor，归属、有效角色、窗口、状态和事务留在 API。

公开展示使用 /api/homepage、/api/portal/competitions/[id]、/api/competitions/[id]/showcase、/api/awards/**、/api/hall-of-fame、/api/profiles/** 的投影；比赛公开详情排 draft/archived，原 /api/competitions/[id] 仍要求登录并提供报名配置。名人堂和人物内嵌 DTO 应用头像/学院专业/头衔开关。社团详情排内部作者与审核字段。API 缺表/故障不伪装为 Web 空记录或 Mock。

Web 同源 /api/** 只转发 HTTP：API_ORIGIN 固定上游，WEB_TRUSTED_ORIGIN 固定浏览器 authority；丢弃客户端 forwarded host/proto，业务写先核对可信 Host 与 Origin，再由 API 验证 CSRF、认证和权限。API 配置 WEB_TRUSTED_ORIGIN 时来源白名单不从转发头扩展。保留 Auth.js x-auth-return-redirect、多个 Set-Cookie、redirect、multipart、下载 MIME/cache、SSE no-transform 和取消。API 的 AUTH_URL/NEXT_PUBLIC_APP_URL 指向可信 Web origin；后端密钥不进入 Web。

默认 WEB_RELEASE_MODE=public 只允许显式公开读，不转发 Cookie、不返回 Set-Cookie、不接受写入，并阻断真实密码、本人和管理页面。受控业务版本使用 trusted；这只是运行隔离开关，不能替代 #83 的审核产物晋级。两个模式都不启用共享缓存。公开素材分发仍依赖 #70/#71 的现行资格，不为预览打开混合私有下载。

地域判断保留 API proxy：Web 页面先读取无业务载荷的 /api/web/access，拒绝时跳转原错误页，服务失败503。客户端 IP 只能选已在入口确认覆盖的 WEB_CLIENT_IP_HEADER；生产 trusted 缺此配置拒绝运行。Zeabur 入口是否覆盖、API origin 是否仅受可信网关访问仍须 #84 实测，不能由本机合成转发头证明。

SSR cache:no-store、动态页面、写后 refresh 保持当前读取。只有会话401视为匿名，资源404视为不可见；API中断时不呈现旧身份/报名。本人详情和资料读取按单次 React request cache 合并，避免同一页面重复请求；没有跨进程共享缓存或异步失效队列。

本地证据：固定 Node22.23.3/pnpm10.34.5，Web lint/typecheck/生产构建和3项传输边界测试通过；私有类型/边界、31单元、14CI和42项隔离PostgreSQL回归通过，独立API生产构建通过。API+trusted Web+public preview 三个进程在一次性合成数据库上完成20项真实HTTP测试，旧页面Action专项不适用于此模式而跳过。覆盖SSR、提交/撤回/修订、Auth.js登录/退出、多Cookie、头像上传/下载、跨用户404、撤权/禁用、来源/CSRF、地域、额度、SSE取消、公开字段和API故障。测试Web进程没有数据库/认证/存储管理凭据。首次并行测试曾与旧demo端口冲突，后改为单文件串行；网关缓存头覆盖和Auth.js响应格式遗漏已修复并回归。Windows信号终止的测试清理改查exitCode和signalCode。

浏览器工具目前无法操作已连接Chrome，尚无真实浏览器验收；远程CI单独记录。未改Zeabur、production source、生产数据库或对象存储。#84继续双project资源/入口/发布验收，#85才切换来源。PR保留开放，不自动合并；此记录不宣布#77整体完成。

## #82 问答 Web 与当前内容（2026-10-05）

Web 问答列表/详情和四处 Action 消费者已迁成 HTTP，提问也使用同一 commands。Question/Answer/Comment 的既有传输类型移入纯 contracts，API 返回当前 canModerate/canAccept，包含次角色和比赛范围；Web 不重新实现权限。公开读取排草稿/归档和隐藏内容，治理身份可读隐藏详情；每个写命令继续在 API 核对身份、归属、状态、额度和正文处理。

列表采用现 API 的20条分页，保留旧链接及上一页/下一页。详情按 answerId 分开问题评论和回答评论，并恢复既有树形回复。Markdown 沿 react-markdown/remark-gfm，不启用原始HTML。请求进行中防重复、锁定编辑；失败保留表单，成功 router.refresh 后按 no-store 获取当前数据。没有新增社区或搜索语义。

本地固定工具链：两侧类型/lint/构建通过，Web3项边界回归通过；API+可信Web+公开预览的22项真实HTTP共21通过、1旧Action专项跳过。新增完整链路覆盖分页、采纳能力、问题/回答评论、恶意链接/HTML、跨比赛、采纳、关闭拒绝、删除评论/回答/问题及隐藏后的匿名/预览/管理员读取。Next.js开始流式响应后not-found可能HTTP200，但页面显示404并排除内容；API始终明确404。该HTTP证据不能替代键盘、IME、移动端和真实浏览器验证。

API CI固定构建公开Web@238f8f7289073f09cdcb0ed103578775944312ac，再运行双进程回归；使用一次性合成数据库，不带生产密钥。远程CI按各精确提交另记。Chrome扩展已不在可用列表，内置浏览器接管超时；本轮未改Zeabur与生产。下一层#83继续管理消费者及可信发布。

#81提交证据：Web PR#95@0f89ded、API PR#37@6427d55均开放；远程run37318280232和37318162400全部成功。此事实不代表浏览器/部署验收或#77整体完成。

## #98 本轮整合验证（2026-10-06）

普通合并 main@3411a56，并按原始基线 0c400d3 到冻结候选 f5126c4 的文件变化恢复 DTO、摘要、首页瘦身、API standalone、HTTP、学生和问答实现。保留 main 的 Schema/报名/查询台/安全模块拆分和既有测试。没有数据库迁移差异。

固定 Node22.23.3/pnpm10.34.5：API lint/typecheck、权限脚本、54 单元、17 CI规则、43 隔离 PostgreSQL、旧全栈与 API standalone build；Web main@2c6f651 的 lint/typecheck、3边界回归与 build。旧兼容 HTTP 24项中19通过、5 split专项跳过；独立API+可信Web+public预览 HTTP 23项中22通过、1旧页面Action专项跳过。覆盖当前角色/撤权/禁用、归属、Origin/CSRF、多Cookie、上传下载、SSE、问答、字段开关与API故障。数据库及存储均为合成一次性数据，浏览器与生产未验证，远程CI另按PR exact SHA记录。

环境影响：开发/CI恢复独立API构建与双仓回归；未来Web/API分别读取既有配置。未改变production ref、Zeabur、生产SQL或真实对象存储。

## #99 管理 HTTP 与 Web 消费

管理页面与社团工作台只消费既有 admin/me HTTP。现有读取/命令已覆盖管理消费者；补齐社团内容详情 canEdit，值来自 API 的现行可编辑状态，读取仍先检查当前社团赋权和对象归属，写入继续复用服务。保留旧审核状态，#53产品改版另行实施。Web沿用main的SQL/安全/表单组件拆分，不复制后端SQL、授权、事务或存储。浏览器与合成HTTP分别记录。环境影响：开发/CI增加管理Web，生产环境本轮不改。

#99 本地验证：Web lint/typecheck/3 边界测试/build，API check（权限、54 单元、17 CI规则）与 standalone build 通过；双仓 HTTP 24 项中 23 通过、1 旧 Action 专项跳过，覆盖24个管理/社团SSR入口、撤权、拒绝、状态能力与停机。Next 流式拒绝可能为200携带明确拒绝重定向，API仍403。内置浏览器使用一次性账号完成登录、SQL查询、社团待审核撤回至草稿、编辑/保存/回显和安全态势读取；不代表所有角色/交互或生产验收。
