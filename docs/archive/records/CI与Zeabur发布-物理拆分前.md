# 物理拆分前历史快照

冻结于 API 0cff60ab53dd88b1e60fcac5f658bc7201be025a。本文保留当时表述及验证记录，现行职责见[运行拆分](../../Web与API运行拆分.md)。

# CI 与 Zeabur 发布

最后更新：2026-10-06

## 1. 实施范围与平台证据

`.github/workflows/ci.yml` 只接受手动 `workflow_dispatch`，push、PR 和合并队列均不自动运行 CI/CD。默认 `deploy=false`，只执行检查；仅维护者手动选择本仓库 `main` 并设置 `deploy=true`，且本次全部检查成功，才允许将精确已验证 SHA 晋级到既有 `production` 分支。其他分支可以手动检查，但不能发布。

2026-09-30 在 Zeabur 生产运行实例只读核对：Node `22.23.3`、pnpm `10.34.5`、Next.js `16.1.1`，存在 `node_modules/.pnpm`，运行代码为 `52e9082c226b8fe857cfbddacf070fea73e3a6b2`，两份原锁文件无工作树变更。因此本次沿用生产 pnpm 锁定依赖，移除冗余 `package-lock.json`，不重新解析或升级业务依赖。

当日 GitHub 分支保护页面明确提示：当前私有组织仓库套餐需升级到 Team/Enterprise 才会强制规则。因此采用独立 `production` 分支接收手动请求且成功 CI 的晋级。**这保证本工作流不会发布失败提交，但具有仓库写权限的人仍能手动 push production 绕过它；它不是不可绕过的分支保护。**

新增 workflow 不等于端到端 CD 已验收。首次启用须依第 5 节核对生产分支、Zeabur source 和真实 deployment SHA。原 `sync-private-pr-to-public.yml` 保持独立；不要给此 CI/CD 配置 PR 添加 `sync-public-ui` 标签。

平台接入记录（2026-09-30）：已将 production 初始化到上述已确认线上 SHA，并回读确认；Zeabur source 已从 main 保存为 production，未选择“保存并重新部署”，原 #131 实例继续运行。CI/CD PR 尚未合并，因此第一次自动晋级和 Zeabur 部署仍待验收。

2026-10-02 代码同步记录：CI/CD PR #4 已合入 main（`1a2c771`）。R0 已合入该基线，固定工具链与既有 production 晋级逻辑保持一致，数据库回归加入必需检查。本轮未核验 Zeabur 运行实例或真实部署，平台验收状态不能由本次分支同步推断。

### 手动运行入口

在 GitHub **Actions → CI → Run workflow** 中选择分支：

- 检查 PR/开发分支：选择该分支，保持发布选项关闭。合并代码本身不触发检查或发布。
- 检查并发布：选择 `main`，勾选“检查通过后发布到 production”。本次运行先执行所有门禁，再晋级同一 SHA与产物回执；main 已前进时拒绝旧提交，不发布未经本次检查的新 main。
- `base_sha` 可填写完整 40 位模块影响分析基线 SHA；默认留空运行全部模块。全局质量、构建、数据库和 HTTP 回归始终执行。

也可使用 CLI：

```bash
# 检查指定开发分支，不发布
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref <branch> -f deploy=false
# 明确请求检查并发布当前 main
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref main -f deploy=true
```

配置合入 main 前，也可手动选择配置分支验证 `deploy=false` 的新工作流；合入后以 main 中的手动入口作为发布依据。新增入口不表示已执行生产发布。

## 2. 统一且可复现的工具链

- 开发、CI、Zeabur 使用 Node.js `22.23.3`、pnpm `10.34.5`；`.node-version`、`package.json` 的 `engines.node`/`packageManager` 和 workflow 对齐。
- `.npmrc` 开启 `engine-strict=true`，Node 版本不匹配时冻结安装直接失败；不再依赖警告提示。唯一依赖锁文件为 `pnpm-lock.yaml`，使用 `pnpm install --frozen-lockfile`。安装后检查 manifest/lock 没有被重写；不要重新生成 npm 锁文件。
- CI 使用 `ubuntu-24.04`，Actions 固定完整提交 SHA。#104移除依赖缓存，隔离信任级别；不缓存`node_modules`或`.next`。构建产物通过不可变Actions artifact保存14天。

本地安装指定 Node/pnpm 版本后执行：

```bash
pnpm install --frozen-lockfile
pnpm run ci
```

`pnpm run ci` 依次执行 lint、typecheck、权限/安全回归、兼容production build和standalone API build。各项可分别执行 `pnpm run lint`、`pnpm run typecheck`、`pnpm test`、`pnpm run build`、`pnpm run build:api`；数据库回归另行执行 `pnpm run test:db`，须显式提供专用 `TEST_DATABASE_URL`。

`typecheck` 先通过 `next typegen` 生成路由类型，再检查源码与 `tsconfig.test.json` 中的测试类型，不依赖之前已运行过 dev/build。权限回归仍使用同一份 `scripts/permission-regression.mjs`；`node --import tsx` 是官方支持的加载入口，不需要 tsx CLI 的临时 IPC 服务。

S1 在 PostgreSQL job 中追加一次 build 与 `pnpm run test:http`：运行 production 模式的 loopback Next server，使用随机测试库和临时上传目录验证真实响应头、Guard 拒绝/限流、代理重定向、下载与 SSE。测试直接调用 Next server，不调用执行迁移的应用 `start`，不使用生产配置。生产晋级 job 继续只调用 GitHub API；触发条件按当前手动发布配置执行。

权限/安全单测是纯规则测试。R0 增加独立 PostgreSQL service 回归，覆盖完整迁移与重放、报名事务回滚、并发唯一性及对象可见性；它仍不能代替浏览器或生产验收。

## 3. 检查与凭据边界

- 手动选择分支时检查该分支的精确 SHA，不自动生成 PR 合并结果检查；评审前应先同步当前 main 并手动检查最新提交。不使用特权 `pull_request_target` 或跨工作流 `workflow_run` 执行未审查代码。
- 检查 job 的 `GITHUB_TOKEN` 只有 `contents: read`，checkout 不持久化凭据。最终汇总 job 没有额外权限。
- CI 不注入 Zeabur token、生产数据库、邮件、S3、Redis 或个人数据密钥。`AUTH_SECRET` 是公开的虚构测试值，不得复制到生产。
- CI 不运行 `pnpm start`、生产迁移、seed 或调试管理员创建。数据库 job 仅在 loopback PostgreSQL service 的随机测试库执行完整 SQL 与重复重放，测试结束后删除本次创建的数据库；不使用生产 `DATABASE_URL`。现有 start 仍先执行 SQL 迁移，本次没有改变它。
- lint/typecheck/权限及安全回归共用一次冻结安装；安装成功后，一项检查失败仍继续其他检查，但 quality job 仍失败。production build 与 PostgreSQL 回归各自独立运行并冻结安装。
- 唯一稳定汇总检查名为 **`CI required`**。它使用 `always()`，仅 plan/modules/quality/build/database 都为 `success` 才通过，failure/cancelled/skipped 均拒绝。
- 工作流仅手动运行，不使用 workflow 级 paths 过滤。模块矩阵按第 6 节选择，全局检查始终执行。所有 job 有超时；同分支的手动运行及 production 晋级串行，不自动取消正在执行的运行，避免中断关键更新。

## 4. 精确 SHA 晋级

仅 `promote` job 获得用户批准的仓库级 `contents: write`，其他 job 保持只读。此 job 不 checkout，也不执行任何仓库业务代码，只用本次短期 `GITHUB_TOKEN` 调用 GitHub API：

1. 仅接受本仓库 `refs/heads/main` 的手动 `workflow_dispatch`，要求布尔输入 `deploy=true`，且依赖本次 `CI required` 成功。
2. 校验本次 `github.sha`与成功的CI required；核验同仓库同运行artifact的ID、SHA、名称、有效期、digest与构建输出匹配。确认candidate仍是当前main；旧运行或污染/过期产物直接拒绝。构建manifest记录源码/锁文件/companion/payload摘要，见[公开运行边界](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/docs/%E5%85%AC%E5%BC%80%E9%97%A8%E6%88%B7%E8%BF%90%E8%A1%8C%E8%BE%B9%E7%95%8C.md#104-ci与独立发布)。
3. 要求 `production` 已由维护者初始化到核实过的线上 SHA；缺失或无权限时失败，绝不自动从待发布代码创建分支。
4. 核对 production 是候选 SHA 的祖先，禁止回退、分叉或未知状态；若已相同则不重复更新。
5. 在更新前再次核对 main，再用 `force=false` 原子快进 production；随后读回并验证 SHA。失败不得用 force 或改发未验证 SHA 重试。
6. Job 摘要记录仓库/SHA/run/artifact ID/digest，只表示源码晋级，不代表Zeabur部署、实际消费该artifact或业务冒烟成功。高权限job不下载执行产物。两仓独立晋级与revert PR回滚；平台操作与旧产物回部署归#106。

main 核对与 production 更新是两个 API 操作，期间仍可能发生极短的人工 push 竞争；非 force 保证不会覆盖分叉历史，候选始终是本运行已经验证过的 SHA。若 main 恰在最后核对后前进，旧的已验证版本可能先发布；新版本需要维护者另行手动启动检查并请求发布。

失败重跑只选择仍对应最新 main SHA、且原本明确请求发布的手动运行；重跑保留原输入，不能把原 `deploy=false` 改为发布。需要发布时新建 `deploy=true` 的手动运行。GitHub 并发组会替换旧的 pending 运行，即使 `cancel-in-progress: false` 也不保证保留所有排队项；不要用旧 SHA 的 rerun 挤掉最新待执行运行。

不使用额外长期部署 token。首次真实晋级后要确认 GitHub token 更新 production 能被 Zeabur 原生集成接收，并核对实际部署 SHA；在观察到这条完整链路前，不宣布完整 CD 链路已验证。

## 5. 首次启用与验收

1. 维护者初始化 `production` 到已确认的线上 SHA；核对 branch ref，不能指向未验证的新代码。
2. 将 Zeabur 既有服务的 GitHub source 分支从 main 切为 production，保留根目录 `/` 和已核对的 build/start 配置。切换可能触发当前版本重部署，需观察状态。不要同时新增另一条发布通道。
3. 创建/更新草稿 PR，手动选择其分支运行 `deploy=false`，核对精确 head SHA 的模块、质量、build 和 PostgreSQL/HTTP 回归，确认 `CI required` 成功、promotion 跳过。评审完成后再合并；草稿 PR 本身不授权合并。
4. 合并后不会自动运行 CI/CD。维护者选择 main 手动运行 `deploy=true`，本次重新检查成功才可晋级 production。记录 GitHub SHA、Actions run、production ref、Zeabur deployment SHA/日志和结果；不能只看绿色 CI。
5. 核对备份、SQL 差异和发布窗口；既有 start 仍运行迁移。按 [生产数据库迁移与回滚手册](https://github.com/gduf-community/competition-Q-A-website/blob/0cff60ab53dd88b1e60fcac5f658bc7201be025a/docs/%E7%94%9F%E4%BA%A7%E6%95%B0%E6%8D%AE%E5%BA%93%E8%BF%81%E7%A7%BB%E4%B8%8E%E5%9B%9E%E6%BB%9A%E6%89%8B%E5%86%8C.md) 完成启动、健康检查与业务冒烟。
6. 未来具备受强制分支规则的套餐后，启用 Require PR、`CI required`、up-to-date、禁 force push 和 bypass，并实测失败 PR 被阻断。仍禁止向 production 直接手动推送日常开发代码。

不默认开启真实身份PR preview。唯一Web的public预览不注入身份/后端管理密钥，不能写业务数据；需要完整隔离业务预览时必须另配合成数据库、存储、邮件/限流和认证密钥。独立API已有内部`/api/health`探针，平台探针配置由#106核实。回退应用不代表数据库回退；发生故障按迁移与回滚手册处理，不为回滚解除非force发布限制。

## 6. 业务模块 CI 与扩展入口

模块清单位于 `.github/ci/modules.json`。当前定义 core、security、competitions、registrations、clubs、profiles、questions、notices、analytics、portal 共 10 个检查模块，沿用现有目录，不代表独立包或部署单元。

- `paths` 是源码路径前缀，最长匹配决定归属；例如报名组件覆盖比赛组件目录的较短前缀。没有显式业务归属的新源码落入 core，触发全部模块。
- `dependsOn` 声明允许的跨模块依赖，`publicPaths` 声明允许导入的现有接口。跨业务仓储只开放 `publicSymbols` 中列出的既有读取函数与类型，禁止跨域写入、namespace 导入和未声明符号。代理记录访问日志的既有例外通过 `allowedImporters` 限定到 `src/proxy.ts`。
- `unitTests` 记录专项单测归属；新增测试未归属、重复归属或文件缺失都会失败。权限脚本、完整 PostgreSQL 与 HTTP 回归记录为 `globalTests`，继续由全局门禁运行，不按业务目录跳过。
- 一个模块尚无单测时，任务只验证该模块 lint，并在日志明确说明缺少专项单测；不得据此声称该业务已独立验收。当前专项单测集中在 core、security、registrations，其他业务仍依赖已有全局回归。

`plan` job 冻结安装后比较精确 base/head SHA。手动输入 `base_sha` 与本次所选分支的 `github.sha` 构成比较范围；删除和重命名同时纳入旧、新路径。分析两个版本的 TypeScript AST 静态 import/export、type import、字面量 dynamic import/require，递归纳入实际消费者。声明依赖用于约束架构，选择任务使用文件级导入图，避免页面组合形成的模块环把所有业务无差别串起来。

共享契约、认证、安全策略/响应头、存储、数据库 Schema/迁移、构建配置、锁文件、CI 实现或未知路径变更触发全部模块。变更范围无效、历史对象不可用或手动运行缺少范围时，也执行全部模块。运行时构造导入、SQL 表关联或外部资源依赖不属于静态图覆盖范围，因此当前全仓 lint/typecheck/权限和全部单测、完整构建、PostgreSQL/HTTP 回归均继续执行；模块矩阵提供专项反馈，不宣称缩减全部 CI 成本。

`modules` matrix 使用 `fail-fast: false`，逐模块执行源码 lint 和其归属单测。`CI required` 同时要求计划、整个矩阵和三项全局检查成功；模块失败、取消、计划失败造成矩阵跳过均不能晋级 production。只有手动 main 运行明确设置 `deploy=true` 且该汇总成功后可晋级，CD 仍整体发布，未增加模块独立部署、迁移或回滚。

本地命令（固定 Node/pnpm）：

```bash
pnpm run test:modules registrations
pnpm run test:ci
node scripts/module-ci.mjs check
node scripts/module-ci.mjs graph
pnpm run ci:plan
```

不提供 `CI_BASE_SHA` / `CI_HEAD_SHA` 时，最后一条命令保守列出全部模块；本地验证 Git 范围时显式提供完整 40 位 SHA。`pnpm run lint` 已包含分层与业务模块边界检查，`pnpm test` 已包含影响分析回归。

新增模块步骤：

1. 在模块清单登记路径、允许依赖、现有公开接口和实际单测；优先沿用业务文件，不新增无消费者的 API 空壳。
2. 执行边界检查与模块专项检查。跨域编排通过被调用域的公开服务/契约；保留的读取仓储例外需明确符号与授权责任，不能开放整库写入口。
3. 更新影响分析回归和本节说明；核对该模块新增、共享核心变更、删除依赖及失败任务的门禁行为。
4. 手动选择 PR 分支运行检查，核对动态矩阵和全部全局门禁。涉及数据库/外部资源的专项检查应先提供隔离测试环境，再增加相应 job 并接入稳定汇总；不复用生产凭据。

## 7. 参考

- [pnpm 冻结安装](https://pnpm.io/cli/install)
- [Next.js typegen](https://nextjs.org/docs/app/api-reference/cli/next#next-typegen-options)
- [tsx Node 加载入口](https://tsx.is/dev-api/)
- [GitHub 分支保护](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)
- [Zeabur GitHub 部署](https://zeabur.com/docs/en-US/deploy/methods/github-integration)
- [Zeabur 健康检查](https://zeabur.com/docs/en-US/operations/monitoring/health-checks)

环境影响：开发/CI/后续生产构建统一为已观察到的生产工具链；生产发布来源改为经过检查的 production 分支后才启用 CD。应用启动/迁移行为未改；平台切换和第一次真实自动发布仍需单独验证。

工具链与CI回归：工具链/冻结安装/本地四阶段/手动触发/全成功汇总/显式 main 晋级的回归在 tests/ci/toolchain.test.mjs，已接入 test:ci。旧 issue 中 PR 自动触发方案已由当前手动 CI 规则替代；分支强制门禁与生产部署仍需独立平台证据。
