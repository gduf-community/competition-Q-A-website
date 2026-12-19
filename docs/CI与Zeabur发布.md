# API CI 与 ECS 发布边界

2026-10-21 ECS部署与事故恢复的历史版本、资源记录和更新边界见[部署记录](阿里云迁移部署.md)；当前线上版本需独立核验。

API 在 PR review 获批准或手动触发后检查；Web 对 push/PR 自动运行。普通 CI 不部署，不接触生产凭据；独立 release 工作流仍遵循原有边界。

组队与私聊的手动默认值、构建清单和配对 HTTP 检查均固定到 Web `d14b0ec5b593b9b45aa48f371200f82fd632f804`。远程检查前确认该提交可从 Web 仓库检出。若 Web 版本变动，应同步核对三个引用，手动运行可用 `companion_web_sha` 指定完整配套提交。

发布时先确认 API 的登录赛事详情已返回 `teamRegistration`，再部署对应 Web。新 Web 在缺少该字段时会关闭团队新增报名。配对检查还应覆盖工作台审批后刷新人数、赛事降额、私信只读和收件箱翻页。

文档链接、源码生成的路由/Schema 索引与 Agent 文字预算由 `pnpm lint` 中的 `check:docs` 执行。报名安全证据只识别实际消费的拒绝结果、显式当前授权和 awaited 审计操作；[可执行反例](../tests/ci/security.test.mjs)验证未使用、未等待和局部同名绑定不能冒领安全能力。

文档链接、源码生成的路由/Schema 索引与 Agent 文字预算由 `pnpm lint` 中的 `check:docs` 执行。报名安全证据只识别实际消费的拒绝结果、显式当前授权和 awaited 审计操作；[可执行反例](../tests/ci/security.test.mjs)验证未使用、未等待和局部同名绑定不能冒领安全能力。

## API 检查与产物

[workflow](../.github/workflows/ci.yml)响应批准的 `pull_request_review` 或 `workflow_dispatch`。批准事件核对review提交、事件head/base与当前live PR一致，所有checkout、产物与 `CI approved` 状态绑定批准的精确HEAD；新提交不能沿用旧批准。手动 `base_sha` 填完整40位SHA做模块影响分析，留空检查全部模块。保留 plan、modules、quality、build、database，安全检查分别由 security-inheritance、dependency-audit、secret-scanning 和 sast 执行；`CI required` 要求全部成功。

固定 Node.js 22.24.0、pnpm 10.34.5，冻结唯一锁文件。`pnpm run ci` 执行 lint/API 边界、typecheck、权限/单元/CI 规则回归与 API build；模块矩阵检查登记的后端源码与专项测试。

2026-12-02：quality checkout 保留完整 Git 历史，lint 的模块检查以 plan 核准的 `base_sha` 为 `CI_BASE_SHA`，分别读取 base/head 源码与各自模块归属，拒绝任何新增且处于循环中的模块依赖；即使修改 dependsOn、或两模块已处于同一存量 SCC，也不能新增成环依赖。本地未设置比较基线时使用 HEAD。该检查包括纯类型、重导出和字面量动态 import，允许删除存量循环及新增无环依赖；未宣称已消除存量循环或建立不可绕过的分支保护。

PostgreSQL job 使用本次随机创建的 loopback 合成测试库，验证迁移、事务、身份、权限与对象边界；构建 API 和工作流内固定 companion Web SHA 后执行双进程 HTTP 回归。单独 API 的 Web 专项跳过须单列，不以单测替代 DB/HTTP 证据。CI 不读取生产密钥或连接。

2026-10-27：默认 companion 更新为已包含官方获奖名单及受控下载 BFF 的 Web `2e0db1921b0bdf93047443960f8a98080f074863`，替换尚无这些路由的旧 `0b0d5949`，不以跳过下载检查处理 404。上传 transport 固定源码指纹仅将 CRLF 规范为 LF 后校验，覆盖 Windows 与 Linux checkout，仍拒绝其他源码字节变化。两项均为开发/CI 修复，不改变生产 Web/API 版本或授权规则。

API standalone 打包保留环境文件/外部链接拒绝与解包探针。runtime manifest 记录 unit、仓库、精确 SHA、companion SHA、平台/架构、锁文件与 payload SHA256；只上传 runtime.tar.gz 和 manifest，保留 14 天。产物用于核验，上传不会部署。

## 手动检查

2026-12-12 整合分支的默认配套版本、运行产物清单和 HTTP 测试均固定为 Web `f0753743ec1301b0fc30cf17923096055608f2be`。该版本包含参赛统计、组队、个人奖状比赛字段和公开搜索消费端。手动检查可显式传入 `base_sha` 和 `companion_web_sha`，批准检查和生产发布规则保持原样。

2026-12-08 整合候选使用 setup-node 7.2.0 的官方固定 SHA，并将默认 companion、runtime manifest 与配对 HTTP checkout 统一固定为本轮 Web `41e726e73ba5120ab86c337d5844727a4b44166f`。手动 CI 显式传入本轮 API main 基线 `e3a7c25bf0e6e1a3fbe23ef716cf3d9eba203e67` 和该 Web SHA；来源 PR 保持开放，批准与发布门槛不变。

2026-12-04 整合候选将默认 companion、runtime manifest 与配对 HTTP checkout 统一固定为 [Web #248](https://github.com/gduf-community/ai-data-competitions-ui/pull/248) 的 `8863546fdedf2fb16a7eeb19e838a0d11b8e4919`。保留批准或手动触发规则；手动运行使用真实 main 的完整 `base_sha`，执行合成 PostgreSQL、实际消费者合同，以及普通/显式 Regex 两套 HTTP。此配置影响开发与 CI，不部署生产。

```bash
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref <branch>
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref <branch> -f base_sha=<full-40-char-sha>
```

此处命令中的分支与 SHA 需替换为实际对象；Windows 可用 `gh.exe`。工作流不接受 deploy 参数；API不因普通PR/main push自动触发，合并队列暂未启用。Web 的独立自动检查见 [Web CI 文档](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/CI与构建.md)。

2026-11-17第六轮将手动默认companion、API runtime manifest与配对HTTP checkout统一锁定Web `284b1841358febfb5844b56a3bf5e618bd1eb911`，实际Schema/消费者对拍为强制步骤，缺配置或模块失败。该Web提交已推送并进入main，可供远端checkout；各API候选HEAD的required jobs结果仍需独立读取，不能沿用历史本地通过。见[第六轮记录](./代码治理第六轮-2026-11-17.md)。

## 停止 CD 与生产边界

GitHub Actions 不修改 production ref、调用部署平台或执行生产迁移。现网已迁至ECS；旧production ref与Zeabur平台订阅属于独立边界，不能从工作流无deploy推断平台订阅已关闭。[API #95](https://github.com/gduf-community/competition-Q-A-website/issues/95)承接原 Web #106 的平台操作与证据。

若另行批准发布，由维护者核对精确源码/产物、备份、运行环境与入口，按[迁移手册](./生产数据库迁移与回滚手册.md)核对目标schema，仅由单一 runner 显式执行本次已审查的新增SQL，禁止对恢复库直接重放全目录；随后验证并启动冒烟。`pnpm start` 不迁移；Web 启动与回退均不写 API Schema/存储。代码回退可经目标仓库 revert PR 和检查，平台实际回部署与数据库恢复是独立操作。

旧手动晋级设计只作为[历史快照](./archive/records/CI与Zeabur发布-物理拆分前.md)。物理拆分的旧部署回执、未取得的 provider digest/入口/演练材料见[运行拆分](./Web与API运行拆分.md)。源码、本地检查、远程 CI 与生产证据分别记录。


## 安全继承与扫描门禁（API #162 第二阶段）

2026-12-04 整合时确认实验摘要 `sourceBaselines.api` 的 40 位值是实际 Git commit，Gitleaks 将其误报为通用 API key。根 `.gitleaksignore` 仅记录原提交、报告路径、规则和行号的精确指纹；不排除目录、文件或规则，后续提交仍扫描，合成真实密钥自检继续执行。

2026-10-31 第一阶段将原 `security` 拆为三个独立作业，并保留既有 `sast` 作业：

| Job ID | 检查名称 | 内容 |
| --- | --- | --- |
| `security-inheritance` | Security / Inheritance | 12 类安全控制、当前权限与负向测试证据 |
| `dependency-audit` | Security / Dependencies | 全部锁定依赖、限时漏洞例外与扫描器异常 |
| `secret-scanning` | Security / Secrets | Gitleaks 合成泄露自检和增量密钥扫描 |
| `sast` | Security / CodeQL | CodeQL 分析与本地 SARIF 门禁 |

四个安全作业不互设 `needs`，一个失败不会阻止其他作业执行；`CI required` 在 `always()` 下逐项要求原有检查及四个安全作业全部成功，失败、取消或跳过均拒绝。Gitleaks 只 checkout 和安装固定扫描器，不配置 Node.js/pnpm 或安装项目依赖。继承、依赖审计和 CodeQL 各自按检查器需要安装冻结依赖，不为共享依赖增加前置作业或 PR 缓存。

`security-inheritance` 与 `secret-scanning` 在完整历史的候选 PR head 上，以事件中的真实 base SHA 分别检查新增/受影响入口和提交范围；普通构建、依赖审计与 CodeQL 检查 GitHub 的 PR 合并候选。无生产密钥、真实用户数据或部署权限；checkout 不保留凭据，不使用 `pull_request_target`、自托管 runner 或 PR 共享缓存。CodeQL 单独作业仅增加 `security-events:write`，本地 SARIF 门禁覆盖无上传权限的 fork。所有 Actions 固定提交；Gitleaks 固定 8.30.1 和下载 SHA256，并用临时合成 token 证明扫描器会拒绝泄露，输出始终脱敏。

第二阶段待实施：先整理 `quality` 和 `database` 内混合的单元、数据库及 HTTP 测试，再分出 `database-regression`、`http-regression` 和 `security-regression`。拆分前需确认每个场景的唯一执行归属、权限撤销/跨对象/非法状态/敏感数据等负向覆盖及双仓和正则配置矩阵，避免把整个 HTTP 套件重复运行到多个 Job。本阶段保留原有测试执行位置、次数和门禁，不将静态证据检查标作实际安全回归通过。

`scripts/check-security.mjs` 追踪 Route Handler、proxy、BFF、上传下载/导入导出及可执行脚本的源码依赖闭包；新增 Server Action 违反现有分仓边界，直接拒绝。既有入口只保留精确摘要基线，**不代表已证明全部旧代码安全**。入口或传递 helper 变化后，在 `.github/security-policy.json` 更新对应 `reviews`：当前闭包摘要、每个 HTTP method 的认证、功能/对象/字段授权、当前权限、Origin/CSRF、限流、Schema、正文/响应上界、缓存、敏感数据、审计、状态机依据，以及实际负向测试的文件和标题。不适用项须写 `not-applicable: ` 和具体理由；首次基线来自真实 base 源码，后续使用 base policy，PR 自改 baseline 不能跳过门禁。

静态 AST 识别导入别名、barrel 和公共包装函数委托，包括 `withApiGuard`、`officialAwardRequest`、`clubContentCommand`。普通 Route、函数和包装器只有可达性，不自动拥有任何控制能力；证明必须指向 `mechanismControls` 中显式登记的具体机制，且只获得对应控制（例如 scope 断言只获得 authorization）。`withApiGuard` 单独按调用选项判定，只有明确 `auth:true` 才算认证，当前权限同时要求认证和 requireCurrentAuthorization；spread/计算属性、禁用的 Origin 分支及相互冲突的调用不获得保障。未知机制按失败处理，需审查具体实现后登记，不按函数名称或前缀猜测。该检查确认机制引用，仍不证明所有分支的完整业务语义或参数作用域。静态引用与测试标题只能建立可复核的证据关联，不能证明完整业务语义；业务授权必须由实际负向测试和独立维护者 Review 共同核对，不以 PR 模板填表代替测试。修改公共 helper 可能影响多个入口，应逐项复核，不能批量补不适用绕过。

### Schema 边界（2026-11-16 增量）

`check-security.mjs` 为 `src/lib/db/schema/` 与 `src/lib/db/migrations/*.sql` 增加独立入口 `schema:src/lib/db/schema`：

- 各 Route/脚本摘要仍包含 Schema 文件；只有当一个入口的闭包变化**全部**是 `src/lib/db/schema/` 或迁移 SQL 文件时，才跳过该入口的逐 Route 复核，由 schema review 统一覆盖；
- repository/Route/脚本代码变化不属于 schema-only，仍按原规则复核；
- schema review 必须提供具体 `scope`、`migrationPlan`、`rollbackPlan`、`dataImpact`、`affectedRoutesSha256`（由依赖图计算）以及 `schema/sensitiveData/audit/stateMachine` 四类依据；至少一个 `tests/database/*.test.ts` 可执行负向测试；可选 `affectedRoutes` 必须全部是当前依赖图中的真实受影响入口；
- 删除整个 Schema 目录时 `SCHEMA_ENTRY` 会消失；检查器会生成空摘要并要求 `schemaRemoval: true` 的显式 review，否则 fail-closed；
- 本地已用「只给 `schema/profiles.ts` 加一行注释」验证：`security:check` 只报 **1 条** schema entry 失效，路线入口不再各报一条；SQL-only 变更也会触发 schema entry；
- 门禁变更本身会改变 `scripts/check-security.mjs` 的摘要，因此该 PR 仍需为脚本 entry 补一条 review；策略本身不能被增量改动绕过。

### 共享安全模块审查（2026-11-17 增量）

保留逐入口审查，在同一 `reviews` 中增加三个固定安全单元：

| review entry | 允许复用审查的文件 | 必须证明的机制 |
| --- | --- | --- |
| `shared-security:storage-key` | `src/lib/storage/storage-key.ts` | `parseUploadStorageKey` 的 schema |
| `shared-security:private-upload` | `src/server/services/upload-download-service.ts` | `readPrivateUploadService` 的 authorization、currentPermissions、sensitiveData |
| `shared-security:public-asset` | `src/server/services/public-asset-service.ts` | `getPublicAssetVersion` 的 authorization、currentPermissions、sensitiveData |

共享 review 的 `sha256` 绑定该文件的完整源码依赖闭包，`snapshot` 同时输出这些摘要；依赖变化也会使旧 review 失效。允许入口继承的变化范围仅为表中三个文件，不能通过策略自定义路径或扩大到它们的整个依赖闭包。未采用共享 review 且自身代码未变的现有模块不要求补登记，也不获得任何新增继承权限。

每条共享 review 要有至少 40 字符的 `scope` 与 `consumerImpact`；`affectedRoutesSha256` 为当前全部普通消费者入口路径排序、以换行连接后计算的 SHA-256（排除 Schema 和共享单元的虚拟入口）。可选 `affectedRoutes` 如填写，必须与完整有序清单一致。`controls` 必须指向表中的具体实现，不能用不适用说明替代授权。两层证据 `negativeTests` 与 `consumerTests` 均不能为空，每项含 `file`、精确 `name`、`sha256`；后者绑定归一化 CRLF 后的整个测试文件。只接受 unit/database/runtime 下的 `.test.ts`，删除、改名、改正文、skip/todo、动态或展开 options、缺少回调均不能继续使用原证据。

只有消费者在可信 base 中已获批精确版本，且自身及其他依赖均未变，才可由有效共享 review 继承原证据。与 Schema 变化同时发生时，两类 review 都必须有效。修改路由授权、其他 helper、增加消费者或删除边界文件仍拒绝共享继承；修改过的入口继续提供逐 method 的独立 review。共享模块缺少或持有失效 review 时拒绝通过。共享审查合入后沿用最多 12 个可信 policy 祖先的恢复机制，同时复核共享审查和旧入口的两层测试，候选分支不能指定历史引用或修改 baseline 自批。

检查器只建立源码、机制、消费者和测试版本的静态关联；对应测试仍由现有单元、数据库、HTTP 作业实际执行，审查者需核对测试覆盖的拒绝行为与受影响消费者。登记 review 不代表已运行数据库、HTTP 或远程 CI。

本地复现：先冻结安装，再运行 `SECURITY_BASE_SHA=<完整基线SHA> pnpm security:check`（PowerShell 使用 `$env:SECURITY_BASE_SHA`）；`node scripts/check-security.mjs snapshot` 输出当前入口摘要。`pnpm audit --json > build/security/audit.json` 后运行 `pnpm security:audit`；CodeQL `security-extended` 输出目录交给 `pnpm security:sast`。依赖扫描覆盖生产和开发依赖；moderate/high/critical、CodeQL 高危或 error、分析失败/缺失、密钥发现均失败。依赖例外绑定 GHSA/包/精确版本，SAST 例外绑定 finding fingerprint，均须原因和不超过 91 天的到期日并经 Review；初始无例外。Gitleaks 扫描 base..head 的提交范围，手动同 SHA 扫描最新提交；既有历史另由 GitHub 原生 Secret Scanning 覆盖，不能从增量通过推断历史无泄露。

Dependabot 每周检查 npm/pnpm 和 Actions，框架与认证依赖分别分组。为使门禁可用，本阶段将 Next/ESLint 升至 16.4.6（修复 GHSA-mfr8-8qww-v76h；此前为 16.4.1）、Auth.js beta.32、Zod 4.6.6、sanitize-html 2.18.x，修复锁文件中的已知漏洞；API 另升级 Drizzle/Sharp，SheetJS 使用官方 0.20.3 tarball（锁文件固定 integrity），并限定旧版工具传递依赖的安全修复版本。该环境变化影响开发、CI 和今后构建的运行产物；**本次不改变现有生产实例**。

2026-11-18 修复手动运行 [44208560638](https://github.com/gduf-community/competition-Q-A-website/actions/runs/44208560638)：名人堂集成改变了入口依赖闭包，但安全记录仍指向集成前摘要。补齐各入口的精确摘要、逐方法控制说明与实际负向用例，并更新 Schema 消费者摘要；历史入口同时记录其源码未变的受信提交。没有重写 baseline 或修改检查器规则。首页异步日志回归改为监听本次请求的 stderr，并显式填满滚动诊断缓冲区，避免旧偏移量因缓冲区截断产生假失败。

[GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) 在本次核对时尚无修复版（npm 最新 4.0.7 仍受影响）。`picomatch@2.3.2`、`4.0.4` 只由 ESLint 开发工具依赖，`pnpm why picomatch --prod` 无结果；其 glob 来自仓库配置，不接受业务 HTTP 输入。候选 policy 为这两个精确版本登记到 **2026-11-25** 的审查例外，届时必须采用上游修复或重新评估；不表示漏洞已修复。完整依赖扫描及扫描器异常拒绝继续执行，其他公告和版本不获豁免。本次只影响开发/CI，不修改生产实例。

工作流汇总检查要求质量、构建/运行、安全继承/依赖/密钥与 SAST 全部成功；失败、取消、跳过均失败。按用户本轮范围，**不配置分支保护、Required Checks、CODEOWNERS 或独立受信任工作流**；这些仍是可由 PR 修改的自动检查，不宣称已建立不可绕过的合并门禁。测试文件/标题关联也仍是静态索引，本轮未加入测试实际执行及覆盖入口的动态证明。

API 的 `regressionMatrix` 绑定现有匿名、普通用户、撤权/到期、赛事/社团 scope、他人对象、非法转换、重复/并发、大正文、上传下载和敏感导出测试；单元、PostgreSQL 和真实双仓 HTTP 作业执行这些测试。`CI required` 是工作流汇总名称，未设为 GitHub 分支必需状态检查。Gitleaks 仅对 security-policy 中符合完整源码路径和 64 位 hex 格式的摘要行豁免 generic key 误报，其他字段、文件和真实 token 仍扫描，不使用全文件忽略。

返回[文档入口](./README.md) · [工程模块](./modules/工程与发布.md)。
