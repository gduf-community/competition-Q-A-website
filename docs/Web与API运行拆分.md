# Web 与 API 运行拆分

执行基线：2026-10-05，main@0c400d33a8ed7243e3536d016f8023817f3deb85。仓库策略见[协作索引](./公开协作与任务拆分.md#9-78-仓库职责与迁移决策2026-10-05)。本轮 #79 提取 API，学生/问答/管理 Web 仍在旧应用；不能以 API 构建成功宣布 #81–#86 完成。

## API 产物与兼容

[build-api.mjs](../scripts/build-api.mjs) 从全部 src/app/api/**/route.ts、现 proxy 和响应头策略计算完整 TypeScript 依赖图，在固定忽略目录 build/api 生成独立 Next.js 16 应用，再构建 standalone。保留 Auth.js、有效赋权、服务、事务、SQL 和对象访问原实现；拒绝页面、组件或旧 Action 进入 API 图。生成 api-inputs.json 包含每个原 HTTP 路径和实际输入文件，不复制 .env、生产配置或学生数据。API 继续保持原 HTTP 路径，原全栈及旧 Action 尚可回退并调用同一业务实现。

`pnpm build:api` 不执行迁移；`pnpm start:api` 只启动新 API，要求显式数据库配置及 32 字符以上 AUTH_SECRET，拒绝 demo。默认 loopback 127.0.0.1:3001，API_HOSTNAME/API_PORT 可覆盖；生产只允许可信网关访问 origin，不能直接暴露内部端口。

standalone 整个目录是发布单元，入口为其中 build/api/server.js；Next 原生宿主管理请求与进程终止。启动脚本转发 SIGINT/SIGTERM 并传播失败，停止进程后不复用连接池。GeoIP 文件按既有相对路径带入私有产物，其版本/许可沿现策略，不引入新的素材公开权限。

## 迁移、健康与发布

迁移仍使用已有受控 `pnpm db:migrate:sql` 流程，只由单一 release runner 执行；Web 和 API replica 的启动均不应并发迁移。同仓过渡时期旧 `pnpm start` 仍会执行迁移，部署双单元时不能同时使用它。新 API 不更换 Schema，也不重复业务规则。

`GET /api/health` 是无业务信息的存活探针，`?ready=1` 执行数据库 select 1，失败为 503，只返回状态且禁缓存。基础探针跳过地域判定，不授予任何其他路径权限；数据库连接超时沿当前 PG_CONNECTION_TIMEOUT_MS。探针不是报名、邮件、存储或业务验收。

配置来自 API 运行环境，构建无生产连接。发布保持维护者手动检查/晋级，不因创建独立产物更改 production 或 Zeabur。#84 负责两个精确版本的部署、连接池总量、独立回滚和同条件内存/CPU/延迟实测；#85 再迁仓。UI 改动不应触发 API 重新部署。

## 验证与依赖

#66 的完整契约清单与 #72/#73/#74 的网关、Web 边界、可信发布共享基础仍需集成；API 清单中的 route-defined 不表示公开资格，必须按现 handler 的字段/权限核对，不能自动把非 admin/me API 公开。所有读写继续通过现 Guard/服务和对象授权。

[API staging 回归](../tests/ci/api-runtime.test.mjs) 验证全入口保留、依赖范围、无环境文件和 stale 清理。本轮已执行 38 项 PostgreSQL 回归及独立 API 的 11 项真实 HTTP 回归，覆盖旧会话撤权、报名事务、安全头、来源、CSRF、下载和 SSE。Node 22.23.3/pnpm 10.34.5 下 API standalone 构建、质量/类型/31 项单元及 14 项 CI 回归通过；产物 156 个依赖链接均在内部，11 项 HTTP 包含撤权/禁用、报名、来源/CSRF、下载、SSE 与健康。Windows 递归复制 fs.cpSync 曾触发原生进程崩溃，改为逐文件复制后构建与 HTTP 通过。产物含平台相关依赖，Zeabur 使用 Linux 自行构建，不能直接部署 Windows 产物。浏览器、远程 CI、双 project 和生产尚未验证。

环境影响：开发/CI 新增 API 构建与启动入口；未来 API deployment 使用相同后端变量加 API_HOSTNAME/API_PORT；生产分支、平台配置、数据库与对象存储本轮不改变。旧应用和新 API 连接池在双运行阶段分别存在，必须将总连接数计入资源验收。

返回[文档入口](./README.md) · [工程与发布](./modules/工程与发布.md)

负责人确认（2026-10-05）：部署使用 Zeabur 同服务器的两个独立 project；#86 不再要求外迁到第二台机器。按 #84/#85 验证和切换两个 project，报告同服务器总成本，不宣称释放服务器资源。
