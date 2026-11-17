# 学院竞赛管理与问答平台 API

平台唯一可信 API，负责 HTTP、认证授权、业务状态、事务、数据库、对象存储和后端回归。全部页面、组件、SSR/BFF 与前端测试在 [Web 仓库](https://github.com/gduf-community/ai-data-competitions-ui)维护。

浏览器 → Web → API → PostgreSQL / Object Storage。本仓不保留页面、客户端组件或 Server Actions。

## 本地开发

使用 Node.js **22.23.3**、pnpm **10.34.5** 和唯一 pnpm-lock.yaml：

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

`pnpm db:migrate` 由单一 release runner 显式执行，执行前阅读[迁移与回滚手册](./docs/生产数据库迁移与回滚手册.md)。Web/API replica 启动均不写 Schema。

## CI 与协作

[API CI](./.github/workflows/ci.yml)在 PR 获批准或手动触发后，核验并检查批准的精确 HEAD，运行模块、PostgreSQL 和固定 companion Web HTTP。`CI required` 汇总质量、构建、数据库、安全继承、全依赖审计、Gitleaks 与 CodeQL；[门禁维护](./docs/CI与Zeabur发布.md)说明入口证据和限时例外。普通 CI 不部署、不使用生产凭据。

[Project #2](https://github.com/orgs/gduf-community/projects/2)统一管理两仓 issue，实施范围为 `Web`、`API`、`Web/API`。按主导职责归仓，跨仓 PR 分别交付并关联原任务；原 Web → API 编号见[任务索引](./docs/公开协作与任务拆分.md)。

## 文档

[名人堂改造完整实施方案](./docs/竞赛平台名人堂改造实施方案.md)：三级完整名单、成员履历、姓名邀请与照片审核；17个执行任务的依赖/文件分工及迁移门槛，当前为待实现计划。

[竞赛数据分析重建方案](./docs/竞赛平台数据分析模块重建方案.md)记录统计模型、工程交付与Project分阶段计划（待实现，非当前功能）。

[荣誉展示图片加载与资源控制优化方案](./docs/竞赛平台荣誉展示图片加载与资源控制优化方案.md)：P0 数据分层与图片预算、P1 缓存和资源控制、P2 缩略图及跨仓验收；当前为待实现计划。

[官方获奖导入](./docs/官方获奖导入.md)提供七表模型、权限、五类来源协议和草稿恢复；正式确认、名单导出与 Web 向导由后续任务承接。

[总入口](./docs/README.md) → [模块](./docs/modules/README.md)、[HTTP 接口索引](./docs/路由与接口索引.md)、[历史归档](./docs/archive/README.md)。Web 页面/组件规范及设计调研原稿均由 Web 维护，跨仓章节和附件归属见[迁移清单](./docs/文档归属与迁移清单.md)。API 保留接口、权限、Schema、状态机与运维事实源。

[第三轮上传对象授权治理报告](./docs/上传对象授权治理-2026-11-16.md)记录当前私有对象策略、在途撤权、验证缺口与第六轮继承边界；本地治理提交不代表生产部署。

API 在会话、地域和数据库前恒时验证 Web 服务身份；缺少、错误或未配置服务凭据返回 403，仅无业务数据的 `/api/health` 例外。BFF 逐路径/方法允许和公开数据 SSR 私网读取在 Web；SQL 查询台已删除，固定分析保留，生产构建门禁拒绝恢复。配对发布和真实网络隔离要求见[公共边界](./docs/公开门户运行边界.md)。

构建产物、测试、浏览器、远程 CI 与生产证据分别记录。停止 GitHub CD 不等于已改 Zeabur 自身触发配置；平台边界见[CI 与 Zeabur](./docs/CI与Zeabur发布.md)，运行和历史部署记录见[物理拆分](./docs/Web与API运行拆分.md)。


当前框架固定 Next.js/eslint-config-next **16.4.6**，React/react-dom **19.2.3**。冻结安装后执行 `pnpm run check:framework`（已接入 CI），再运行既有质量、构建和 runtime 校验；[兼容依赖与环境影响](./docs/开发环境与生产环境差异.md)记录官方依据。

[第六轮治理记录](./docs/代码治理第六轮-2026-11-17.md)汇总各轮组合、安全与行为边界、配对版本及验证层级；本地交付不代表远端CI或生产发布。
