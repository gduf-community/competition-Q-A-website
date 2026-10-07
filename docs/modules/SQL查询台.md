# SQL 查询台

物理拆分后的职责：本仓只保留可信 HTTP API；本文涉及的页面、组件、SSR、BFF 和前端交互在[独立 Web](https://github.com/gduf-community/ai-data-competitions-ui)维护。已删除源码的冻结链接用于历史追溯，现行后端入口以[HTTP 索引](../路由与接口索引.md)为准。

最后核对：2026-10-05（堆叠实现基线 937d32a8024c7e4a71008ce97e1e1ca67e6916e9，未合并至main）。当前是白名单结构化查询构建器，SQL 预览最终通过安全数据加载器在应用内计算。

## 入口与实现

| 入口 | 功能 |
| --- | --- |
| `/admin/analytics/sql` | 视图/字段选择、查询构建、预览与结果 |
| `/api/admin/analytics/schema` | 当前角色可见的伪映射目录及 maxLimit |
| `/api/admin/analytics/sql/validate` | 校验结构化 QueryDraft，返回预览、错误和警告 |
| `/api/admin/analytics/sql/run` | 重校验、加载安全数据、计算并返回结果 |

[服务](../../src/server/services/admin-sql-console.ts)、[共享类型](../../src/lib/admin/sql-console-types.ts)、[界面](https://github.com/gduf-community/ai-data-competitions-ui/blob/3a8324df5acd248047f53e2ef27945c076567d5f/src/components/admin/analytics-sql-console-view.tsx)构成调用链。物理 Schema 和可查询目录是不同事实源：见[数据库映射](../数据库表字段映射.md)与[当前查询白名单](../数据库表字段映射_查询白名单标注版.md)。

服务职责：兼容服务入口只负责一次 public→internal 转换、准备、加载与执行组合；catalog 维护原目录/角色/关系/映射，query 承接纯校验/预览/内存计算，loaders 承接服务端 scope 与八个数据源。公开函数/常量、API、白名单和审计契约保持。

## 请求与执行契约

`SqlConsoleQueryDraft` 表达 from、select、join、where、groupBy、having、orderBy 和 limit。服务端按表、字段、用途与当前角色验证，并为 SELECT 空项填充安全默认字段。默认 limit=100，上限 1000；输出 `columns/rows/rowCount/elapsedMs/truncated`，`rowCount` 为截断前的计算结果数量。

服务加载各白名单视图的数据，随后在内存执行关联、条件、投影、聚合、排序和截断。预览 SQL 不会作为用户任意字符串提交到 PostgreSQL 执行；白名单 analytics 名称也不表示数据库真的创建了同名物理视图。

部分数据加载器带 180 天回溯与自己的数量约束，结果 limit 不等于底层扫描上限或全库完整性保证。数据量增大时应测真实加载/关联成本，不能仅靠 1000 行输出限制宣称性能受控。

执行资源预算：每个加载源及 JOIN 中间结果最多 20,000 行；单次查询最多 5,000,000 工作单位，计入字段资格化、JOIN 索引/匹配/复制和筛选/分组/聚合/排序的保守预留。超预算抛错，HTTP 继续使用现行私有 no-store 失败契约。阈值是本地合成负载验证过的保守保护值，不是部署 SLA 或硬超时；现有 loader 的查询/回溯/数量上限保持，检查发生在 loader 返回后，不能限制数据库扫描或单次仓储读取内存。未采用 Promise.race 或声称浏览器取消会中止服务器。

## 伪映射和授权

前端使用内部名称SHA256派生的 `view_/col_/out_` 编号（稳定散列），Schema、预览、错误、结果列 key 需要保持公开映射语义。内部名称只用于受限开发文档，不能把本文或数据库映射直接作为前端接口输出。

表级可见性与字段权限由服务中的 catalog、role tables、loader 和 `allowedIn` 联合决定；标注 `masked` 的标识也不能自动解释成任意使用/导出合法。Schema 可见不表示任意关联可执行，运行入口仍要重新校验。

## 界面与导出

前端职责：入口组合视图浏览器/查询编辑器/结果；单一 useSqlConsole 持有草稿与 schema/执行状态，query-draft 维护纯构建与本地预览，export-result 维护可见列的安全导出。请求使用现行 requestJSON/CSRF、AbortController 和代次，编辑/换表/重置/卸载使旧响应失效；新增停止等待只取消客户端等待，不承诺后端停止。白名单失败有显式重试。结果每页 50 条，仅分页已获准返回的 rows；计算总数/返回数/截断分别展示。CSV/XLSX/复制导出所有已返回行的可见列，CSV 完整转义，XLSX 保留数字/布尔/null 类型并按列位置生成，字符串公式前缀受保护。

## 修改与验证

新视图需同步目录、角色表、字段用途、loader 的行范围/脱敏、公开映射和前端选择器。增加字段不能直接放宽基础表读取；不得把后台可达性替代查询台表级授权。

回归：未知编号、内部名伪造、禁止字段、越权视图、非法 JOIN、聚合/HAVING 约束、默认和最大 limit、截断/rowCount、预览/错误/导出列名映射、跨比赛范围、空数据及加载失败。旧“自由 SQL”设计已归档，不能据其建议开放原始 SQL 执行。

当前回归：增加查询目录的角色/次角色矩阵、敏感字段排除、非法表/字段/函数/JOIN 拒绝及真实数据库下范围/匿名 ID/截断回归。公开目录预览与执行的同一草稿回归已修复并取消旧TODO。现有事务、归属、CSRF、存储故障及 HTTP 回归继续执行，测试结果与浏览器/生产验收分开。

返回[模块目录](./README.md) · [文档总入口](../README.md)
