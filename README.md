# 学院竞赛管理与问答平台 API

平台唯一可信 API，负责 HTTP、认证授权、业务状态、事务、数据库、对象存储和后端回归。全部页面、组件、SSR/BFF 与前端测试在 [Web 仓库](https://github.com/gduf-community/ai-data-competitions-ui)维护。

浏览器 → Web → API → PostgreSQL / Object Storage。本仓不保留页面、客户端组件或 Server Actions。

[站内私聊](./docs/modules/站内私聊.md)覆盖组队、正式报名及管理员单独联系。部署前先应用 0055，默认关闭。

## 本地开发

使用 Node.js **22.24.0**、pnpm **10.34.5**；Next.js/eslint-config-next **16.4.6**、React/react-dom **19.2.3**。依赖以 [package.json](./package.json) 与唯一 [pnpm-lock.yaml](./pnpm-lock.yaml) 为准：

```bash
pnpm install --frozen-lockfile
pnpm dev --port 3001
```

先按[环境说明](./docs/开发环境与生产环境差异.md)配置本地数据库与认证变量，并在 Web/API 两端注入同一 `API_SERVICE_TOKEN`（32 随机字节，64 位小写 hex）；Web 在自己的仓库启动。联调使用隔离合成数据，后端管理凭据只放 API。

## 检查、构建与运行

```bash
pnpm run ci
node scripts/check-docs.mjs
```

默认检查包括 lint/边界、typecheck、权限/单元/CI 规则测试与 API 构建。数据库和实际 HTTP 回归使用显式 loopback `TEST_DATABASE_URL`，运行方式见[工程模块](./docs/modules/工程与发布.md)。

`pnpm build` 只生成 `build/api/.next/standalone`；`pnpm start` 只启动 API，不执行迁移。`build:api`/`start:api` 暂保留 alias。生产启动要求数据库、`AUTH_SECRET`、`API_SERVICE_TOKEN`、规范 `WEB_TRUSTED_ORIGIN`，并核对 `AUTH_URL`/`NEXT_PUBLIC_APP_URL` 一致。

`pnpm db:migrate` 默认只读检查状态；单一 release runner 以显式 `MIGRATION_DATABASE_URL` 和 `--apply` 执行未应用增量。历史库先核准并登记基线，版本/校验和与执行记录由数据库账本维护，详见[迁移与回滚手册](./docs/生产数据库迁移与回滚手册.md)。Web/API replica 启动均不写 Schema。

## CI 与协作

[API CI](./.github/workflows/ci.yml)在 PR 获批准或手动触发后，核验并检查批准的精确 HEAD，运行模块、PostgreSQL 和固定 companion Web HTTP。`CI required` 汇总质量、构建、数据库、安全继承、全依赖审计、Gitleaks 与 CodeQL；[门禁维护](./docs/CI与Zeabur发布.md)说明入口证据和限时例外。普通 CI 不部署、不使用生产凭据。

[Project #2](https://github.com/orgs/gduf-community/projects/2)统一管理两仓 issue，实施范围为 `Web`、`API`、`Web/API`。按主导职责归仓，跨仓 PR 分别交付并关联原任务；原 Web → API 编号见[任务索引](./docs/公开协作与任务拆分.md)。

## 文档

[2026-12-04性能优化实施记录](./docs/性能优化实施记录-2026-12-04.md)逐项列出双仓优化与仍需运行证据的条件项；本地验证不代表生产发布。

概览核对：2026-11-18，API main `46933d828c3a58fbd12b2712e6ad5a60fde2452d`、Web main `099da0af7082808bc3b80604844ea27cd30f5ade`。本文同步源码与任务入口；历史测试、远程 CI、浏览器和生产记录保留各自日期与版本。

[名人堂改造完整实施方案](./docs/竞赛平台名人堂改造实施方案.md)：合同 C0 与数据模型 A1 已合入 API main，Web W1–W7 页面/组件已合入；API 业务 PR #205–#210 仍为开放堆叠，真实接口联调、存量迁移及集成验收尚未完成。三级展示开关默认关闭，合并页面不代表已启用或发布。

[竞赛数据分析重建方案](./docs/竞赛平台数据分析模块重建方案.md)与[参赛指标字典 v1](./docs/modules/数据看板.md)定义学生、队伍、时间及分母口径。多赛比较复用各赛窗口和同一平台总体。[参赛名单、导出及跨赛共同人员](./docs/modules/数据看板.md)另验当前报名数据权限。各阶段实现与验收单独跟踪。

[报名时间事实](./docs/modules/数据看板.md)说明入口公开、补录、更正和窗口版本。[首交趋势](./docs/modules/数据看板.md)说明日新增、生命周期、时滞与历史覆盖。[查询性能回归](./docs/modules/数据看板.md)记录复测命令与本机样本。

[荣誉展示图片加载与资源控制优化方案](./docs/竞赛平台荣誉展示图片加载与资源控制优化方案.md)：年度→赛事→证书分层、24 条分页及 Web 近视口图片已合入；缓存协商、资源优化、缩略图和真实环境性能验收继续按任务推进。

[官方获奖导入](./docs/官方获奖导入.md)覆盖私有来源、草稿与人工决议、原子确认、更正/撤销、正式名单、双视图导出和授权统计；Web 已有单赛事名单/更正/撤销/导出，完整导入向导仍待交付。个人奖状分类、年份和上传者修改重审见[成果与奖状](./docs/modules/成果与奖状.md)。

[总入口](./docs/README.md) → [模块](./docs/modules/README.md)、[HTTP 接口索引](./docs/路由与接口索引.md)、[历史归档](./docs/archive/README.md)。Web 页面/组件规范及设计调研原稿均由 Web 维护，跨仓章节和附件归属见[迁移清单](./docs/文档归属与迁移清单.md)。API 保留接口、权限、Schema、状态机与运维事实源。

[第三轮上传对象授权治理报告](./docs/上传对象授权治理-2026-11-16.md)记录当前私有对象策略、在途撤权、验证缺口与第六轮继承边界；本地治理提交不代表生产部署。

API 在会话、地域和数据库前恒时验证 Web 服务身份；缺少、错误或未配置服务凭据返回 403，仅无业务数据的 `/api/health` 例外。BFF 逐路径/方法允许和公开数据 SSR 私网读取在 Web；SQL 查询台已删除，固定分析保留，生产构建门禁拒绝恢复。配对发布和真实网络隔离要求见[公共边界](./docs/公开门户运行边界.md)。

构建产物、测试、浏览器、远程 CI 与生产证据分别记录。停止 GitHub CD 不等于已改 Zeabur 自身触发配置；平台边界见[CI 与 Zeabur](./docs/CI与Zeabur发布.md)，运行和历史部署记录见[物理拆分](./docs/Web与API运行拆分.md)。


[第六轮治理记录](./docs/代码治理第六轮-2026-11-17.md)汇总各轮组合、安全与行为边界、配对版本及验证层级；相关代码已合入主线；报告内各次本地验证、远端 CI 与生产发布仍按各自精确版本判断。

[参赛学生快照](./docs/modules/报名与审核.md)记录正式提交修订的身份来源、未核验成员和纠正审计。发布前按[迁移手册](./docs/生产数据库迁移与回滚手册.md)应用 0051 并显式回填。
