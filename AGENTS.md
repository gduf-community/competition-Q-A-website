# AGENTS.md

社团改版使用0030 revision与0031业务运维ledger；当前SQL逐文件清单见[src/lib/db/migrations/README.md](./src/lib/db/migrations/README.md)。SQL runner默认只读状态检查，写入须显式MIGRATION_DATABASE_URL与--apply/--baseline；历史库先核准基线，禁止重放历史SQL。执行账本、连接与回退规则见[迁移手册](./docs/生产数据库迁移与回滚手册.md)。审核写入口已退役；回退不得恢复审核时代应用。


默认中文。先遵守用户要求，再遵守本文件与 docs。修改前读当前源码和文档，最小可验证修改，保留用户工作。

本仓是学院竞赛管理与问答平台 API：src/app/api、src/server、src/lib、scripts、tests、data 和 docs。完整页面、组件、SSR、BFF 与前端测试归 gduf-community/ai-data-competitions-ui，禁止 UI 或 Server Actions 回流。

Node.js 22.23.5、pnpm 10.34.5、唯一冻结锁文件。build/start 默认 API-only；start 不执行迁移。迁移由单一 release runner 显式 db:migrate，SQL 与权限变更同步对应文档。

保留现有业务权限、当前有效赋权、对象归属、状态机、事务与 HTTP 契约；菜单不能授权。优先修改既有入口，不做无关重构或预先抽象。

文档入口为 docs/README.md → modules/README.md、路由与接口索引.md、archive/README.md；新增或移动文档维护全部入口。运行 node scripts/check-docs.mjs 和 git diff --check。源码、单元/DB/HTTP、浏览器、远程 CI 和生产证据分别陈述。

针对 PR/提交区间/远程分支的正式 Review 先读 docs/AI边界与安全评审提示词.md，默认增量只读；普通开发不扩大为全仓审计。Review 沿 HTTP、权限、服务、仓储、Schema 与 Web 调用链，检查平行入口、安全头、契约和专项边界；未授权不推送、合并、部署或生产写入。结论给精确路径/行号并区分新增、既有和待验证问题。

## 规则与执行约束

| 规则 | 执行约束 |
| --- | --- |
| 新增或受影响入口的安全继承中，角色谓词为 false 时必须保证进入拒绝分支；历史已审代码只能按受信 base 的精确入口/依赖摘要继承 | `scripts/check-security.mjs` 的有限布尔检查和 `inheritedBaseline`；`node --test tests/ci/security.test.mjs` 验证组合条件、依赖变化和候选自批无效，由 `pnpm test:ci` 和 CI 执行 |
| 私有上传读取必须经 `readPrivateUploadService`，以服务内部解析的同一 key 校验 scope/归属，读取前后重验当前会话、有效期与引用；通用 POST 解析后用完整当前角色授权 | `upload-download-service.ts` 穷尽 scope 分派；`tests/unit/upload-authorization.test.ts` 真实路由矩阵和在途撤权/引用删除/过期/故障测试，由全量及 core 模块 CI 执行；安全继承精确绑定服务闭包及负向测试，新增 scope 未处理会导致 typecheck 失败 |
| 官方获奖 Schema 变化须与指定 Web 实际适配器、命令、查询和 BFF 对拍；不能用旧 companion 缺能力为由绿色跳过 | `pnpm test:contracts` 要求显式绝对 `TEST_WEB_DIRECTORY`，缺配置/模块失败；CI 配对 job 必跑；实际 DB/HTTP 继续验证生产者与消费者 |
| 社团命令只能确认本次事务提交的行版本，创建重放不能接受他人后续修订 | `club-repository` 返回事务行快照；`tests/database/applications.test.ts` 的 COMMIT 后交错测试与 `tests/runtime/security-http.test.ts` 的创建重放/409 通过 `pnpm test:db`、`pnpm test:http` 和 PostgreSQL CI 执行 |
| 社团及用户JSON写入先鉴权，再按实际字节限1MiB；退役命令不消费body，删除用户严格刷新当前授权 | `readBoundedJson` 与 `tests/unit/bounded-json.test.ts` 覆盖分块/伪长度/取消/合法最大正文/撤权/503，由clubs模块和全量CI执行；真实HTTP补验无业务副作用 |
| 完整集合不能静默截断：社团内容/管理员最多1000、联系方式50、用户响应赋权1000；允许历史超量数据向限内收敛 | 具体仓储SQL MAX+1在hydrate/解密前拒绝；用户PATCH预检及事务内返回快照限制；DB/HTTP/真实route oracle执行，未宣称全库内存预算 |
| 用户 PATCH 的状态与非社团角色、返回快照和审计必须同事务；社团命令单独提交，响应不能包含他人提交后的赋权 | `updateAdminUser` 与 `bindClubAdmin` 锁定用户并形成限内快照；`user commands` DB 回归覆盖 COMMIT 后交错、超限回滚/收敛和锁等待撤权，真实 HTTP 覆盖无效比赛/审计失败回滚，由原 DB/HTTP CI 执行；性质索引为 `users.atomic_update` |
| Next不得回退到GHSA-mfr8-8qww-v76h受影响版本 | `check-framework.mjs` 拒绝低于16.4.5，`tests/ci/toolchain.test.mjs` 以真实子进程验证匹配manifest也不能接受16.4.4；框架检查与依赖审计由CI执行 |
| Schema专项合入后，仅可从可信base的Git祖先恢复已审旧入口；旧摘要须确实获批、非Schema依赖不能变、两层专属负向测试必须仍可执行 | `inheritedBaseline` 校验base Schema review与旧入口精确快照，最多查12个policy祖先；`tests/ci/security.test.mjs` 覆盖后续PR、候选变更、非Schema变更、未审入口、失效review及删除/skip两层证据，不修改存量baseline |
