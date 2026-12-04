# 安全检查入口

入口继承、依赖审计与 SAST 判定由[安全门禁](../scripts/check-security.mjs)、[可执行反例](../tests/ci/security.test.mjs)和[CI](../.github/workflows/ci.yml)维护；授权、状态和事务的业务回归见[测试目录](../tests)。不再维护另一份通用 AI 提示词或过期入口快照。

这些检查的覆盖范围见[安全组件](./安全组件与响应策略.md)。生产入口与迁移事实见[运行记录](./生产数据库迁移与回滚手册.md)。

返回[文档入口](./README.md)。
