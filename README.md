# 学院竞赛管理与问答平台 API

API 负责认证授权、业务状态、数据库事务和对象存储。页面、SSR 和同源 BFF 在 [Web 仓库](https://github.com/gduf-community/ai-data-competitions-ui)。

按 [.node-version](./.node-version) 和 [package.json](./package.json) 选择 Node.js 和 pnpm。先[配置本地环境](./docs/开发环境与生产环境差异.md)，使用隔离数据库和合成数据。

```sh
pnpm install --frozen-lockfile
pnpm dev --port 3001
```

`pnpm run ci` 运行本地检查和构建。数据库、双仓 HTTP 回归见[工程与发布](./docs/modules/工程与发布.md)。`pnpm start` 只启动已有构建，数据库变更按[迁移与回滚手册](./docs/生产数据库迁移与回滚手册.md)单独执行。

[API 文档](./docs/README.md) · [业务模块](./docs/modules/README.md) · [双仓协作](./docs/公开协作与任务拆分.md)
