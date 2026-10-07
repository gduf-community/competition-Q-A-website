# 学院竞赛管理与问答平台 API

本仓库是平台唯一可信 API，负责 HTTP、认证与授权、事务、数据库、对象存储和后台业务逻辑。唯一 Web 位于 [gduf-community/ai-data-competitions-ui](https://github.com/gduf-community/ai-data-competitions-ui)，负责全部页面、组件、SSR 和 BFF。

浏览器 → Web → API → PostgreSQL / Object Storage。本仓库不包含可启动的 Web 页面或 Server Actions。

## 开发与检查

使用 Node.js 22.23.3、pnpm 10.34.5 和唯一 pnpm-lock.yaml。

`pnpm install --frozen-lockfile` 后按[环境说明](./docs/开发环境与生产环境差异.md)配置变量。`pnpm dev` 仅开发 API；Web 在其仓库启动。

`pnpm lint`、`pnpm typecheck`、`pnpm test` 和 `pnpm build` 构成默认 CI。数据库和 HTTP 回归另用 loopback 的合成 TEST_DATABASE_URL，见[工程模块](./docs/modules/工程与发布.md)。

`pnpm build` 生成 build/api/.next/standalone；`pnpm start` 只启动该 API，不执行迁移。`pnpm db:migrate` 是单一 release runner 的显式 SQL 步骤，执行前阅读[迁移与回滚手册](./docs/生产数据库迁移与回滚手册.md)。build:api/start:api 暂作 alias，稳定一个发布周期后再移除。

API 生产运行要求数据库、AUTH_SECRET、规范 WEB_TRUSTED_ORIGIN，以及与它一致的 AUTH_URL/NEXT_PUBLIC_APP_URL；详情见[运行拆分](./docs/Web与API运行拆分.md)和[公共边界](./docs/公开门户运行边界.md)。

## 文档入口

[总入口](./docs/README.md) → [模块](./docs/modules/README.md)、[HTTP 接口索引](./docs/路由与接口索引.md)、[历史归档](./docs/archive/README.md)。部署与晋级见[CI 与 Zeabur](./docs/CI与Zeabur发布.md)。源码、本地测试、浏览器、远程 CI 和生产证据分别记录。

## 私有服务认证与 BFF 配对

业务 API 必须配置运行时 API_SERVICE_TOKEN（64 位小写 hex、32 随机字节），与配套 Web 相同。proxy 先验证服务身份，再读取用户/地域/数据库；只有 /api/health 例外。Web BFF 默认拒绝，公开 JSON 只供私网 SSR。SQL 查询台已删除，固定分析保留，生产构建拒绝恢复 SQL。开发/CI 只用合成值；Web 不持有 DB/认证签名/存储管理凭据。配对部署和真实网络/egress 验收见[公共边界](./docs/公开门户运行边界.md)。本次未部署、未修改数据库或存储。
