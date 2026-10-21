# Release / Deploy：隔离交付与双人批准

这是 API 草稿 PR 的离线实现，不是已接通的生产发布系统。普通 CI 不变；新入口仅手动触发。生产执行函数、工作流 deploy 和目标 receiver 均保持关闭，已有生产快照拒绝不能由新流程绕过。

## 用户操作与隔离边界

最终入口区分 `plan`（仅构建计划）、`prepare`（构建固定配对、私有交付并提出申请）、`approve` / `revoke`（批准或撤销同一请求）、`deploy`（当前固定拒绝）。源码 SHA 必须完整且属于各仓 main 历史；迁移仅可选 none 或审核过的 0033→0034。

- 无云权限的 build job 构建 API/Web 各一次，使用两个精确 SHA 互绑。只输出四个 runtime/manifest 文件，不附环境配置或用户数据。
- 私有 GitHub artifact 在两个独立 runner 间传递，固定本次 run ID/attempt 名称、一天保留期；额度不足就停止，不买额度、不自动删除其他 artifact，也不退回临时二进制分支。此前配额失败尚未证实解除。
- 固定完整 SHA 的 `release-deliver.yml` 在新的 runner 上独立复核两 SHA 是 main 祖先，再检验四文件集合、来源声明、双向 manifest 和哈希；不导入、执行或解包构建物。只有该 job 获得上传角色。依赖安装使用受审控制器锁文件、`--ignore-scripts`。
- 交付控制器上传原字节至私有 OSS，再申请绑定 source JSON 摘要的 GitHub OIDC JWT。它证明受信 job 校验并声明了这些字节，不是独立可复现构建证明，也不能证明所选源码本身无恶意。
- 受信 `release-event.yml` 再签发发起/批准/撤销事件；固定两人 proffitteoy（204656371）与 AnApple02（243102818）互批，发起者不能自批。绑定 requestId、releaseDigest、target、nonce、run，拒绝 rerun 与过期事件。
- `admin-gate.mjs` 现在必须同时确认 API/Web 两仓当前 admin。现有 GITHUB_TOKEN 跨仓 permission API 能否成功未实测；403/404/429 一律停止。若不足，需单独确认可读取两仓 Metadata 的 GitHub App 安装身份，不能自动生成长期 PAT 或扩大角色。
- `release-invoke.yml` 只唤醒固定 CommandId。云助手成功仅表示命令完成，不能作为发布成功回执。

三个 reusable 工作流都必须调用固定完整 SHA，并在 checkout 前从 GitHub 认证 HTTPS OIDC 响应核对自身 `job_workflow_sha/ref`。RAM 与 root 策略也必须固定相同提交；可修改的调用方 if 条件、仓库变量、分支名都不是生产安全边界。

## 目标接收、暂存与恢复

`receiver.mjs` 无参数、root-only，使用固定 GitHub JWKS 与 root 私有策略。当前仅接收来源和批准回执，退出78说明生产仍被阻断；不调用备份、SQL、systemctl 或包内代码。

- `receive-queue.mjs` 限400条对象列表、10个事件/次、3个新来源/次；只读现有私有桶前缀，禁止删除。来源 JWT 必须在有效期内首次接收；成功验签后保存 root-only 来源回执，之后批准可核对该回执而不延长 JWT 有效期。
- `ledger.mjs` 独占锁、WAL、fsync 与原子 rename，维护全局 request/run/nonce 防重放。任何遗留 lock/pending/next 都阻断重放和空队列；不自动解锁或重跑。来源回执使用独占锁、临时文件、fsync、无覆盖 link 发布；不确定结果保留恢复标记。
- `stage-approved.mjs` 只下载批准摘要对应的四文件；限100MiB、流式哈希、取消/过期/撤销检查，不覆盖失败 inbox。未接入正式 receiver，后续启用目标暂存仍需安装与配置验收。
- `safe-stage.py` 使用标准 tarfile/gzip 解析器，拒绝绝对路径、..、重复项、硬链接、设备、稀疏条目和环境文件。先写普通文件，再创建并解析内部符号链接。限制单文件128MiB、解包总量750MiB、8万条目、tar流1GiB、PAX元数据64KiB；gzip CRC 与尾部读取也检查。
- 文件/回执/目录 fsync 后才发布暂存目录；rename 后 fsync 失败保留锁。暂存只在 root 私有目录，不修改 live release/current。激活前仍需复核当前批准、暂存字节和配置，不能把旧 staging receipt 当持续有效授权。
- 合成异常注入不等于真实断电试验。未知结果只读检查，另行批准恢复；不删 attempt/lock 绕过。

`execution-contract.mjs` 的生产函数硬拒绝，没有环境开关能启用。合成演练逐项校验 preflight→backup→drain→migrate→switch→accept，副作用前写 intent，非零/缺字段/非有限值不能写成功回执。验收必须包含至少300秒真实应用结果、high/max/OOM/swap/重启增量、PSI和主机余量。它是后续生产 adapter 的严格接口，不是已实现的现场备份/迁移/切换命令。

## 精确云配置合同

完整纯 JSON 生成器：`cloud-contract.mjs`。待核实输入见 `cloud-contract.pending.json`。此函数仅渲染，拒绝缺失 ID/浮动 SHA，不创建资源。当前已知目标为 cn-heyuan / i-f8zahg7wd8kz6t2rl25d；桶为广州 aicompetitions。账号数字 ID、现有 provider/role 和固定发布 CommandId 未核实，不能把占位符用于生产。

1. GitHub issuer `https://token.actions.githubusercontent.com`；STS audience `sts.aliyuncs.com`。仓库 OIDC subject 使用 `[repo,context,job_workflow_ref]`，仅信任 API/main/指定 reusable 完整 SHA。JSON 中的 subject 必须与实际签名 claims 对照，不能凭模板宣布已接通。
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
