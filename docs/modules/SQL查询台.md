# SQL 查询台（已删除）

2026-10-07：Web 页面、组件、共享草稿类型，以及 API 的 schema/run/validate 路由、目录、加载器与执行服务全部删除。不提供替代运维 SQL。仅保留固定业务分析 `GET /api/admin/analytics`，仍由 API 检查当前授权。

Web 对旧路径返回 404；API 在有效服务认证之后对旧路径返回 404。缺少或错误服务凭据的业务请求先返回 403。

[生产构建门禁](../../scripts/build-api.mjs)拒绝 SQL 路由和 SQL console 输入模块；[回归](../../tests/ci/api-runtime.test.mjs)包含重新加入入口与传递导入的拒绝夹具。

历史实现见[删除前源码](https://github.com/gduf-community/competition-Q-A-website/blob/793d7b473d9d5b29aa02aab35a9a25b71d4dd42f/src/server/services/admin-sql-console.ts)、[旧白名单说明](../数据库表字段映射_查询白名单标注版.md)和[早期设计](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/sql查询台前端设计.md)，不作为现行能力。数据库表与迁移保持，不执行生产写入。

返回[模块目录](./README.md) · [文档总入口](../README.md)
