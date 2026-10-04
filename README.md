# 学院竞赛管理与问答平台

面向学院的比赛发现、报名审核、比赛问答、社团内容和成果展示平台。当前根目录是 Next.js 全栈应用，业务源码位于 src，第三方模板目录只作参考。

- [文档总入口](./docs/README.md)：现行基线、操作手册、活动计划和历史归档。
- [模块文档](./docs/modules/README.md)：全部 20 个业务/基础模块的入口、权限、数据、限制及验证。
- [路由与接口](./docs/路由与接口索引.md)、[代码组织](./docs/代码组织.md)、[回归清单](./docs/端到端回归执行清单.md)。
- [公开协作与任务拆分](./docs/公开协作与任务拆分.md)：公开 UI 与完整系统的协作边界。

## 本地开发

项目规定 Node.js **22.23.3**、pnpm **10.34.5**；唯一 pnpm-lock.yaml，先确认版本与依赖。配置要求见[开发/生产差异](./docs/开发环境与生产环境差异.md)，不要提交实际密钥或用生产数据库做测试。

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm run check` 执行 lint、typecheck 和测试；`pnpm run ci` 追加 build；数据库回归使用隔离 TEST_DATABASE_URL，见[数据模块](./docs/modules/数据与迁移.md)。

`pnpm start` **先运行 SQL 迁移，再启动应用**；迁移、seed、回填和调试账号脚本均可能写数据库，执行前阅读[迁移与回滚手册](./docs/生产数据库迁移与回滚手册.md)。

## 文档维护与证据

```powershell
node scripts/check-docs.mjs
git diff --check
```

按[文档维护约定](./docs/文档维护约定.md)同步模块、路由、数据参考和导航；[根规则](./AGENTS.md)与[文档规则](./docs/AGENTS.md)约束开发协作。模块说明按源码核对，测试、CI、浏览器和生产状态各自需要证据；历史方案不作为现行实现承诺。
