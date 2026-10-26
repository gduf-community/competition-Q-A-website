# Release / Deploy：隔离交付与双人批准

这是 API 草稿 PR 的离线实现，不是已接通的生产发布系统。普通 CI 不变；新入口仅手动触发。生产执行函数、工作流 deploy 和目标 receiver 均保持关闭，已有生产快照拒绝不能由新流程绕过。

## 用户操作与隔离边界

最终入口区分 `plan`（仅构建计划）、`prepare`（构建固定配对、私有交付并提出申请）、`approve` / `revoke`（批准或撤销同一请求）、`deploy`（当前固定拒绝）。源码 SHA 必须完整且属于各仓 main 历史；迁移仅可选 none 或审核过的 0033→0034。

- 无云权限的 build job 构建 API/Web 各一次，使用两个精确 SHA 互绑。只输出四个 runtime/manifest 文件，不附环境配置或用户数据。
- 私有 GitHub artifact 在两个独立 runner 间传递，固定本次 run ID/attempt 名称、一天保留期；额度不足就停止，不买额度、不自动删除其他 artifact，也不退回临时二进制分支。此前配额失败尚未证实解除。
- 固定完整 SHA 的 `release-deliver.yml` 在新的 runner 上独立复核两 SHA 是 main 祖先，再检验四文件集合、来源声明、双向 manifest 和哈希；不导入、执行或解包构建物。只有该 job 获得上传角色。依赖安装使用受审控制器锁文件、`--ignore-scripts`。
- 交付控制器上传原字节至私有 OSS，再申请绑定 source JSON 摘要的 GitHub OIDC JWT。它证明受信 job 校验并声明了这些字节，不是独立可复现构建证明，也不能证明所选源码本身无恶意。
- 受信 `release-event.yml` 再签发发起/批准/撤销事件；固定两人 proffitteoy（204656371）与 AnApple02（243102818）互批，发起者不能自批。绑定 requestId、releaseDigest、target、nonce、run，拒绝 rerun 与过期事件。
- `admin-gate.mjs` 与 `deliver-pair.mjs` 的跨仓检查（collaborator permission 与 commit ancestry）现在通过 `github-app.mjs` 用 GitHub App 安装令牌完成——`GITHUB_TOKEN` 无法跨仓读取，故 `generateAppJwt` 现场签发 RS256 JWT 换取安装令牌，不落盘、不扩权。App 凭据由三个仓库 secret 注入（`RELEASE_ADMIN_APP_ID` / `RELEASE_ADMIN_APP_PRIVATE_KEY` / `RELEASE_ADMIN_INSTALLATION_ID`）；App 须对两仓具备 `Members: read`（permission）与 `Contents: read`（compare 祖先）权限。非 201/403/404/429 一律停止，不生成长期 PAT。
- `release-invoke.yml` 只唤醒固定 CommandId。云助手成功仅表示命令完成，不能作为发布成功回执。

三个 reusable 工作流都必须分别调用固定完整 SHA，并在 checkout 前从 GitHub 认证 HTTPS OIDC 响应核对自身 `job_workflow_sha/ref`。RAM 与 root 策略必须匹配各自工作流的固定提交；不同工作流可以使用不同版本。可修改的调用方 if 条件、仓库变量、分支名都不是生产安全边界。

## 目标接收、暂存与恢复

`receiver.mjs` 无参数、root-only，使用固定 GitHub JWKS 与 root 私有策略。当前仅接收来源和批准回执，退出78说明生产仍被阻断；不调用备份、SQL、systemctl 或包内代码。

- `receive-queue.mjs` 限400条对象列表、10个事件/次、3个新来源/次；只读现有私有桶前缀，禁止删除。来源 JWT 必须在有效期内首次接收；成功验签后保存 root-only 来源回执，之后批准可核对该回执而不延长 JWT 有效期。
- `ledger.mjs` 独占锁、WAL、fsync 与原子 rename，维护全局 request/run/nonce 防重放。任何遗留 lock/pending/next 都阻断重放和空队列；不自动解锁或重跑。来源回执使用独占锁、临时文件、fsync、无覆盖 link 发布；不确定结果保留恢复标记。
- `stage-approved.mjs` 只下载批准摘要对应的四文件；限100MiB、流式哈希、取消/过期/撤销检查，不覆盖失败 inbox。未接入正式 receiver，后续启用目标暂存仍需安装与配置验收。
- `safe-stage.py` 使用标准 tarfile/gzip 解析器，拒绝绝对路径、..、重复项、硬链接、设备、稀疏条目和环境文件。先写普通文件，再创建并解析内部符号链接。限制单文件128MiB、解包总量750MiB、8万条目、tar流1GiB、PAX元数据64KiB；gzip CRC 与尾部读取也检查。
- 文件/回执/目录 fsync 后才发布暂存目录；rename 后 fsync 失败保留锁。暂存只在 root 私有目录，不修改 live release/current。激活前仍需复核当前批准、暂存字节和配置，不能把旧 staging receipt 当持续有效授权。
- 合成异常注入不等于真实断电试验。未知结果只读检查，另行批准恢复；不删 attempt/lock 绕过。

`execution-contract.mjs` 的生产函数硬拒绝，没有环境开关能启用。合成演练逐项校验 preflight→backup→drain→migrate→switch→accept，副作用前写 intent，非零/缺字段/非有限值不能写成功回执。验收必须包含至少300秒真实应用结果、high/max/OOM/swap/重启增量、PSI和主机余量。它是后续生产 adapter 的严格接口，不是已实现的现场备份/迁移/切换命令。

### Production adapter 集成协议（离线实现，尚未连接现场 helper）

`production-adapters.mjs` 增加固定进程调用器、严格阶段回执和失败补偿状态机；并非把生产执行永久简化成一个抛错函数。当前 receiver 及 `executeProduction` 尚不导入它，因为既有快照拒绝尚未独立解决（现场执行器源码已于 2026-10-23 定位并核对，见下「现场源码已核对」）。拟安装的 `/opt/competition-release-controller/production-helper.mjs` 是**新协议目标路径，不是已存在或已验证的现场文件**，不能直接安装后宣称现有工具兼容。

固定调用协议为 `/usr/bin/node <固定 helper> --operation <枚举>`，无 shell、无任意参数、无工件内脚本；stdin 仅 version/operation/requestId/releaseDigest/target/显式 migrations JSON。helper 根据 root 私有登记解析配置和已批准暂存目录，不接受请求指定数据库、文件路径、unit、SQL、环境变量或命令。helper 本身必须 root 所有、无可写父目录/符号链接、单硬链接，SHA256 与独立安装批准一致；入口清空继承环境。部署包中的 `ecs-start.mjs` 只能由已审核 unit 以应用身份启动，不能作为 root 迁移脚本执行。

| 固定阶段 | 必须由现场 helper 实际完成并返回的事实 |
| --- | --- |
| preflight | 双向配对/暂存字节验证、当前 schema 与回退配对兼容、资源余量、固定 helper 清单验证；尽可能维护前完成 |
| configBackup | 新建不覆盖的受限配置/unit/nginx回退副本，摘要回执不含秘密；这不是数据库快照 |
| drain | 仅主站维护入口，排空长上传并确认 writers 停止；不影响 MLflow |
| frozenBackup | writers 停止后 PG18 私网 verify-full 备份，TOC/基线与独立恢复演练验证；不能只凭 pg_dump exit0 |
| migrate | none 或精确0033→0034摘要清单，单事务、schema验收、显式回执；不伪造 Drizzle ledger，不执行全目录 |
| switchPair | 保留旧配对，只切完整新配对与相应 API cache/unit 配置，检查 system.control 后的生效资源值；维护入口保持 |
| accept | 真实应用至少300秒、health/ready/页面与 high/max/OOM/swap/重启/PSI/机器余量；非fixture证明 |
| openIngress | 仅主站 vhost，nginx -t 后平滑 reload、公网验证；MLflow和其他配置不变 |
| rollbackCode | 仅明确兼容当前schema的旧完整配对；保留新表、数据库与对象，保持维护入口，不恢复数据 |

成功回执必须包含 version=1、operation、相同 requestId/releaseDigest/target、exitCode=0、ok=true、outcome=complete 及代码中各阶段精确字段。stdout 仅JSON且最多16KiB，stderr最多64KiB并丢弃不公开；单进程最多1500秒且不得超过授权截止。调用超时终止独立进程组，结果不确定，不自动重试。客户端中止和远端事务提交可能竞态，不能假称杀进程等于数据库回滚。

仅**已知切换完成、完整负向只读验收**可进入已明确批准的代码补偿；helper 异常/非零/部分结果、未知切换或 DDL 提交状态都进入只读调查。journal 必须由调用方持锁并逐条 fsync；写 journal 失败停止所有后续步骤和补偿。临时回滚窗口用 `min(expiresAt, rollbackBefore)` 限制，运行中跨截止也不登记成功；停止发布不主动关闭站点。代码补偿保持维护页，恢复公开入口仍需重新验证，不能自动掩盖故障。

**接通所缺的精确交付**：目标操作员现有首次更新 helper（含 `--preflight-backup`）的完整无秘密源码、准确路径/SHA256、CLI 输入与回执格式；它调用的0033/0034增量与基线验证 helper、维护排空/unit/nginx切换及300秒验收 helper 的相同信息。当前工作区只有 `deploy/ecs/stage-release.py`（仅暂存）和 `scripts/apply-migration.mjs`（遍历整个目录，禁止用于本次增量），没有上述现场脚本。不要传环境文件、dump、私钥或用户数据。得到源码后才能编写新协议 shim 的实际操作，校准退出状态/部分完成判断并继续演练；不能从交接摘要推断不存在的 flag。

### 现场源码已核对（2026-10-23）

四个执行器已在 ECS 定位，SHA256 与 `first-update-contract.mjs` 的 pin 完全一致，真实 CLI 已确认（不是 `production-adapters.mjs` 拟安装协议，二者仍需新 shim 桥接）：

| 现场文件 | 字节 | SHA256（与 pin 一致） | 实际 CLI |
| --- | --- | --- | --- |
| `production-incremental.cjs` | 35388 | `3a14c353…df3b88` | `--preflight`（只读）/ `--backup`（冻结快照）/ `--migrate --backup-sha256 X --receipt-sha256 Y`（单事务 0033→0034）/ `--self-test` |
| `snapshot-validation-20261021.cjs` | 25203 | `379e1dd2…89f21c` | `--backup` / `--restore`（排练库 competition_validate）/ `--self-test`；也是 production-incremental 的 `require(HELPER)` 模块 |
| `switch-first-update.py` | 19746 | `08ea2a33…b767f7` | `--preflight-backup` / `--maintenance` / `--stop`（1320s 排空）/ `--activate` / `--resume` / `--rollback-code`，各带 `--approval-ref` 等参数 |
| `verify-first-update.py` | 7326 | `f4a2dbc1…5b4c9c` | `--run`（300s 只读验收 + `QA_PROOF_SHA256`）；依赖 `competition-mail-release-canary-v2-20261021.py` |

桥接 shim 的九阶段映射与回执字段翻译、以及「生产执行时间窗（900s 批准 vs 1320s 排空 + 300s 验收 + 780s QA）」「PSI 观测（现场 verify 不测 PSI）」「restore 排练并入 frozenBackup」等语义差异，仍需在后续生产 PR 中校准并独立审查；本条仅记录源码已核对，不宣称已接通。

父任务随后提供的源码消息被传输截断（正文明确出现 `…11086 tokens truncated…`），因此当时不把它计为完整源码交付。`first-update-contract.mjs` 记录可信八文件清单及固定配对，已实际核对本仓0033/0034的11989/1021字节与SHA。2026-10-23 已在 ECS `/opt/competition-ops/` 定位其余三份执行器源码及 `/opt/competition-ops/snapshot-validation-20261021.cjs`（摘要379e1dd23a44071c17db7d7c0eced79661ff4c08bd425b635cce2f790a89f21c），逐一核对 SHA256 与 pin 一致（见上「现场源码已核对」）。既有执行器仅对应6b1b9624/23348060及原payload，未来任意SHA不能直接复用；更换版本须重新准备受审绑定，不绕过单次标记。

### 桥接 shim 已交付（2026-10-25）

`production-helper.mjs`（含 `production-helper.test.mjs`、`production-runbook.md`）已把九阶段协议接到四个现场执行器的真实 CLI，`--self-test` 离线 32 项全绿。身份不再写死在 helper 里，而是从 root 私有绑定文件 `/etc/competition-release/release-binding.json`（仓库源 `deploy/release/release-binding.json`）读取，缺失时回退到内置的已受审首更绑定。这样 helper 源码是版本无关的「发动机」，未来发版只换绑定文件 + 换现场执行器并重新受审，不改 helper 本体。`frozenBackup` 复用 10-21 已完成的 restore 排练证据（该执行器一次性不可重放，见 `production-runbook.md` 第 4 节）。`executeProduction` 与快照门仍硬拒绝：只有真实双人批准的那次发布才独立清门，本 shim 不打开生产开关。

现场计划的排空可达1320秒、QA总期限780秒，维护通常15–25分钟加排空。当前900秒请求批准窗口与1200秒CloudAssistant调用适用于记录事件，不能直接承载这次完整更新。生产接入前必须明确区分事件接收时效与绑定digest的执行授权期限，并审核总时限/取消/恢复；不得静默把现有批准延期，也不能让外层先杀执行器再盲重试。

当前新增测试覆盖状态机各阶段失败/部分完成、日志持久化失败、过期/停止/回滚截止、代码补偿失败，以及本机真实合成子进程的超时/输出超限/非零/JSON处理；未调用现场 helper，未测试真实PG、systemd、nginx或断电恢复。

## 精确云配置合同

完整纯 JSON 生成器：`cloud-contract.mjs`。待绑定输入见 `cloud-contract.pending.json`，当前具体提案见 `cloud-proposal.json`。部署合同拒绝缺失 ID/浮动 SHA；单独proposal模式允许null但不生成Invoke权限，不创建资源。父操作员2026-10-21 15:02UTC只读完整列表确认：账号1908878677479450、cn-heyuan / i-f8zahg7wd8kz6t2rl25d Running，OIDC provider为空、五个角色均服务关联角色、固定命令列表为空。桶为广州aicompetitions。CommandId必须经授权创建后读回再绑定；不能用占位ID或通配command授权。开发环境一次GitHub仓库metadata查询返回Forbidden，未重试，repositoryId/ownerId仍为null。

生成器必填 `deliverSha`、`eventSha`、`invokeSha` 三个完整 SHA，不再接受单一 `controllerSha` 作为输入。当前分别固定为 `ff71c96aabb7b839a9ea5f65a1d5494703160c51`、`074588c7aa5c41a26f5dae84afc55551bbf8d08d`、`074588c7aa5c41a26f5dae84afc55551bbf8d08d`，与 `release-deploy.yml` 的调用一致；不能为统一版本把 deliver 回退到旧版。接收端策略保留 `controllerSha` 字段，事件策略取 `eventSha`，`buildSourcePolicy` 取 `deliverSha`。RAM 信任策略的 Action 是 `sts:AssumeRole`；STS HTTP 请求的 Action 仍是 `AssumeRoleWithOIDC`。

`transport.mjs` 在 STS 层输出 `StsUnavailable:` 加安全 JSON，再抛出原有 `StsUnavailable`，因此即使上层只记录固定失败提示也能保留诊断。`reason` 区分 `InvalidParameters`、`NetworkError`、`Timeout`、`InvalidResponse`、`HttpError` 与 `StsError`；收到响应时保留 `httpStatus`。JSON 响应中的 `Code` 和 `RequestId` 分别映射为 `stsCode`、`requestId`，仅允许最长 128 字符的错误码格式和 UUID 格式请求 ID，非法值及回显的 OIDC token/临时凭证统一替换为 `redacted`。不输出响应正文、Message、响应头或原始异常/cause；错误页面、无效 JSON、超限响应、缺失或过期凭证归为 `InvalidResponse`，仍可通过状态码识别 HTTP 故障。不自动重试。

1. GitHub issuer `https://token.actions.githubusercontent.com`；STS audience `sts.aliyuncs.com`。仓库 OIDC subject 使用 `[repo,context,job_workflow_ref]`，仅信任 API/main/指定 reusable 完整 SHA。JSON 中的 subject 必须与实际签名 claims 对照，不能凭模板宣布已接通。
   拟建provider名competition-github；CA指纹仍需从实际受信任证书链核实，提案保留null、不猜历史指纹。IssuanceLimitTime拟1小时，不代替JWT自身过期校验。依据[CreateOIDCProvider官方参数](https://www.alibabacloud.com/help/en/ram/developer-reference/api-ims-2019-08-15-createoidcprovider)。
2. `competition-release-upload` 仅 `oss:PutObject/GetObject` 到 `acs:oss:*:<ACCOUNT_ID>:aicompetitions/_competition-releases/v1/*`，无 List/Delete/ACL/其他桶。上传含 Content-MD5、forbid-overwrite、GET哈希验证，SDK重试关闭；未知 PUT 结果停止。
3. `competition-release-invoke` 仅固定命令与实例 ARN 的 `ecs:InvokeCommand`、`DescribeInvocations`、`DescribeInvocationResults`；Invoke 限 `ecs:CommandRunAs=root`。无 RunCommand/Create/Modify/DeleteCommand/SendFile/SSH/RDS/RAM/安全组权限。客户端固定 Once、无 Parameters、禁用重试。RAM 无已验证的 RepeatMode 条件，因此不能宣称阻止所有定时调用；目标账本仍必须幂等。
4. 固定命令：`exec /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/node /opt/competition-release-controller/receiver.mjs`，`EnableParameter=false`。这是受限 root 程序执行权限，不是无特权操作；实际命令创建和代码安装尚未进行。
5. `/etc/competition-release/policy.json` root0600，父目录0700；`/var/lib/competition-release/{sources,inbox,staged}` root0700。OSS读取复用既有 `/etc/competition/handoff/oss.json`，不把凭据交给GitHub、不在应用包内放凭据。

账号 owner/root 能修改策略和接收器，本设计不防这些超级权限。现有业务 OSS key 覆盖整桶，专用前缀不能隔离它；签名能发现篡改，不能保证可用性。无 Enterprise、付费 attestation、公共透明日志、长期签名key、KMS或新实例。

## 仍需确认、接通与真实验收

- 核实账号、已有身份与命令，确认精确 OIDC subject/角色策略并安装受审 receiver；未执行。
- 验证两仓 Metadata 权限和私有 artifact 配额；不足需具体授权，不能自动扩权/付费。
- 开启 transport/invoke 仓库变量、真实 OIDC/STS/OSS/CloudAssistant 正负向验收；当前全部关闭。
- 实现并审查生产 adapters，独立解决既有快照拒绝，再批准准确版本的现场备份、迁移、切换与回滚边界。合成 adapters 不能代替此步骤。
- 不默认每次停站；是否需短维护依据兼容性与单机切换排空方案决定，不承诺零停机。新库已接受写入后禁止直接回切旧Zeabur/旧库。

当前不得将原型合并后描述为已跑通的一键发布。真实双人验收需要两位本人操作，不模拟第二人，不擅自联系第三方。截图教程必须记录真实获准流程后单独提交文档PR，遮去秘密和用户数据。

本次临时测试授权至2026-10-21 23:00 UTC，未实现单人绕过。17:00 UTC后若严重阻塞导致故障，停止发布并只读自查，不自动修复；停止任务不等于关站。临时例外须另审具体digest/目标/截止，不转为永久策略。

## 离线验证

```sh
node --test deploy/release/*.test.mjs
PYTHONDONTWRITEBYTECODE=1 python3 deploy/release/safe-stage_test.py
node scripts/check-docs.mjs
git diff --check
```

测试只使用合成数据和本地临时目录，不连接真实OSS/数据库、不执行生产receiver。真实云运行、断电恢复、截图和应用更新均未验证。

官方接口依据：
- https://docs.github.com/en/actions/reference/security/oidc
- https://docs.github.com/en/rest/collaborators/collaborators#get-repository-permissions-for-a-user
- https://github.com/actions/download-artifact
- https://www.alibabacloud.com/help/en/ram/developer-reference/api-sts-2015-04-01-assumerolewithoidc
- https://www.alibabacloud.com/help/en/ecs/developer-reference/api-ecs-2014-05-26-invokecommand
- https://help.aliyun.com/en/ecs/user-guide/use-ram-to-implement-permission-control

- GitHub compare 祖先检查接口：https://docs.github.com/en/rest/commits/commits#compare-two-commits
