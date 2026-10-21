# Release / Deploy 管理员入口与云侧合同

推荐：私有 API 仓库的 workflow_dispatch → 无生产凭据构建 → GitHub OIDC 短期上传角色 → 现有 aicompetitions 桶独立 _competition-releases/v1/ 前缀 → 固定云助手 CommandId 唤醒 ECS 接收器。无 Enterprise/KMS/新实例/长期 AccessKey/SSH key。新独立工作流只支持管理员构建计划；生产操作被明确阻断。现场被拒的 --preflight-backup 不得通过此路径执行。

## GitHub

- 控制入口仅在 gduf-community/competition-Q-A-website。构建读取该私有仓库：GITHUB_TOKEN contents:read；读取本仓 CI 结果才增加 actions:read/checks:read。没有 contents:write/actions:write/packages/attestations 权限，不改 main/production。
- Web gduf-community/ai-data-competitions-ui 为已知公开仓库，匿名读完整固定 SHA 和公开检查结果，不需要跨仓 PAT；若未来变私有则停止，不能扩用本仓 GITHUB_TOKEN。届时单独审查限定两个仓库的 GitHub App 只读安装权限，不在本方案预先创建。
- 只有受审发布 job 申请 id-token:write，构建不获得云调用角色；同仓两个固定 SHA 的输入不是身份信任条件。
- 为 API 仓库配置 OIDC 自定义 subject，包含 repo、context(ref)、job_workflow_ref。分别把上传/调用步骤做成受审 reusable workflow，调用方固定到完整提交 SHA，RAM 信任精确匹配主仓/main/对应 reusable SHA。不要只允许宽泛 repo:* 或整个 main 的任意工作流；最终 subject 必须根据真实签名 claims 核对，不能猜旧版格式。
- 不依赖付费 private environment required-reviewer。由有仓库写权限的用户手动 dispatch；ECS 再核验签名 actor_id 是否在批准的发布人白名单。已选双人政策为固定 A/B 互为发起与批准：A 发起 B 批准，B 发起 A 批准；不是第三人发起再两人批准。两人已核实：proffitteoy（204656371）、AnApple02（243102818），两仓当时均为 admin。运行时仍检查当前 API 仓库 admin；静态名单不代表永久权限。纯状态机 approval-gate.mjs 已合成测试，但未接入持久账本或生产执行。

## RAM/OIDC 两个短期角色

新建一个 GitHub OIDC provider：issuer https://token.actions.githubusercontent.com，STS audience 精确 sts.aliyuncs.com。两个角色均只信任对应受审 reusable workflow 的精确 subject。默认申请 900 秒 STS，会话到期后不复用；具体时长服从 STS 服务下限/角色设置。没有新 RAM 用户或长期 AK。

上传角色 competition-release-upload：
- oss:PutObject、oss:GetObject
- 资源仅 acs:oss:*:<ACCOUNT_ID>:aicompetitions/_competition-releases/v1/*
- 不授予 ListObjects、DeleteObject、PutObjectAcl、桶策略/版本/生命周期设置、其他 bucket、ECS/RDS/RAM。
- 上传路径为完整 release UUID/run ID，不使用 latest。每件使用服务端 forbid-overwrite，固定文件集合，总量≤100MiB；GetObject 用于上传后摘要核对。PutObject 权限本身包含覆盖能力，不能把请求头宣称为 IAM 的不可变保留；signed manifest 检测后续篡改，失败关闭。

调用角色 competition-release-invoke：
- ecs:InvokeCommand，仅同时列出 acs:ecs:cn-heyuan:<ACCOUNT_ID>:command/<FIXED_COMMAND_ID> 和 acs:ecs:cn-heyuan:<ACCOUNT_ID>:instance/<EXISTING_INSTANCE_ID>
- 条件 ecs:CommandRunAs 精确 root（需要切换现有 systemd 服务；这是固定受审 root 接收器的执行权，必须明确批准，不能称完全无特权）
- ecs:DescribeInvocations、ecs:DescribeInvocationResults，同样只限上述 command/instance，输出仅安全状态/计数/哈希。
- 不授予 RunCommand、CreateCommand、ModifyCommand、DeleteCommand、SendFile、StartTerminalSession、ModifyInvocationAttribute、实例重启、网络、安全组、RDS 或 RAM 操作。
- 现有 RAM 文档支持同时限定 CommandId/InstanceId，但 InvokeCommand 仍可接受 RepeatMode/Frequency；未找到限制这些参数的 RAM 条件。工作流必须 Once，接收器必须锁与一次性收据拒绝重放。不能声称 IAM 已阻止所有定时调用。

所有权限均只附给新角色，不叠加 FullAccess。提交正式策略前填入由目标已核实的账户/实例 ID；不能拿 IP 代替实例 ARN。当前不知新 CommandId，因此占位符不是可执行策略。

## ECS 固定命令与现有凭据

仅由管理员一次性创建固定命令和安装 root-owned receiver；CI 无创建/修改权。禁用自定义参数，命令只以绝对路径、清空环境启动固定 receiver，不把 Parameters 代入 shell。接收器从固定 OSS requests 前缀低上限扫描已签名请求，不接受任意 URL、shell、SQL 文件名或系统路径。

ECS 读取既有 root0600 OSS 配置用于 List/Get；不传给 GitHub，不增加实例角色（避免同机 MLflow 通过 metadata 得到额外权限）。实际现有 RAM 为整桶 List/Get/Put，前缀不是对既有业务身份的隔离：业务 key 仍可能读取/覆盖发布对象，签名只能防伪造激活，不能防可用性破坏。若要求更强保密隔离，需要单独批准收窄既有身份或另设存储，不能声称本方案已具备。

root 接收器必须固定受审动作集、固定两应用目录和单一 vhost；不触碰 MLflow、topo、其他库/桶。初始安装默认 executionEnabled=false，现有拒绝动作列为阻断；安装权限不等于生产执行许可。应用备份、维护、DDL、切换是后续独立授权。

## 无付费 attestation 的来源证明

设计使用 GitHub 自身签名的短期 OIDC JWT，不新建长期签名 key：上传完成后，受审发布 job 对 canonical manifest 精确字节 SHA256 申请另一张 JWT，audience 为 urn:competition-release:sha256:<digest>。这张 audience 不在 RAM provider 的 STS audience 中，不能用于云 STS 兑换。JWT 和 manifest 仅存私有 release 前缀，不上传公共透明日志，也不写 Actions 日志。

ECS 使用固定 GitHub issuer discovery/JWKS 验证签名、alg/kid、iss、aud、exp/nbf、repo/owner ID、main ref、精确 reusable workflow ref/SHA、run_id/run_attempt、获准 actor_id，禁止采用 JWT 自带 jku/x5u 任意地址。校验 manifest 固定 schema、目标身份、nonce、两 repo SHA、控制器 SHA、包/SQL 摘要及所有字节后才保存 root-only 一次性接收回执。JWT 必须在有效期内首次接收；过期停止，不延长 exp 或跳过验证。重试要同一包生成新接收授权并核对已有状态，不重建包或重跑迁移。

这是利用官方 OIDC 自定义 audience 的本地应用协议，并非 GitHub 官方 artifact attestation 或独立可复现构建证明。它证明获信 job 对这个摘要作了声明；不能证明源码没有恶意。必须先做 JWT 错误签名/错误 audience/repo/workflow/过期/重放/对象篡改合成测试和隔离真实身份验证，未通过不得启用。最小方案因此不需要持久签名 secret、付费 KMS 或 Enterprise。

## 用户可逐项批准的四件事

A. 仓库与身份配置：新增受审 dispatch/reusable workflow；API 仓库 OIDC subject 设置；新 GitHub provider 和上述两角色/最小策略。无长期凭据。仅批准配置，不自动发版。
B. 交付：现有私有 aicompetitions/_competition-releases/v1/ 接收≤100MiB/次、无秘密/数据的代码包、manifest、短期来源 JWT；不自动删除、不改变桶设置。存储和跨地域取包仍产生现有 OSS 用量，不能承诺免费。先按当前额度核对；不加预算、不买产品；达到约定保留量则停，不授予 CI 删除权。
C. 目标持久安装：root-owned receiver/状态目录、公用 GitHub 信任配置、固定无参数 CloudAssistant CommandId、发布人 actor_id 白名单。无新端口/SSH/实例角色；初始禁用执行。固定 root 命令的权限风险必须明示。
D. 首次真实生产执行与教程：在前述审查/身份负向测试及现有现场拒绝独立解决后，单独批准确切 release ID、备份、迁移、维护窗口、切换和回滚条件。只有真实流程完成后截网页写教程。现阶段不执行 D。

GitHub 不需要套餐升级：使用普通仓库 workflow/OIDC，无原生私有 attestation、environment reviewers 或 GitHub artifact 存储。仍依赖已有 Actions 可用分钟，额度不足就等重置/停报，不能无授权付费或改用 ECS 重型构建。

## 官方证据

- 固定命令与实例资源授权：https://help.aliyun.com/en/ecs/user-guide/use-ram-to-implement-permission-control （同时限定两种资源的示例）
- InvokeCommand 的资源类型、CommandRunAs、RepeatMode：https://www.alibabacloud.com/help/en/ecs/developer-reference/api-ecs-2014-05-26-invokecommand
- 结果查询资源范围：https://www.alibabacloud.com/help/en/ecs/developer-reference/api-ecs-2014-05-26-describeinvocationresults
- GitHub OIDC 自定义 aud、subject、reusable workflow claims：https://docs.github.com/en/actions/reference/security/oidc
- 阿里官方 OIDC action：https://github.com/aliyun/configure-aliyun-credentials-action （实现时审查并固定 commit，不用浮动 v1）
- STS OIDC 信任前提：https://www.alibabacloud.com/help/en/ram/developer-reference/api-sts-2015-04-01-assumerolewithoidc
- OSS 精确对象前缀权限：https://www.alibabacloud.com/help/en/oss/user-guide/ram-policy/
- GITHUB_TOKEN 权限：https://docs.github.com/actions/reference/authentication-in-a-workflow


## 本次实现状态（不能作为安装完成证明）

- `.github/workflows/release-deploy.yml` 独立命名、手动触发、独立 concurrency/jobs/summary。传统 `.github/workflows/ci.yml` 字节未改。`operation=plan` 校验当前仓库 admin 后构建固定配对；`operation=deploy` 明确 exit78，绝不调用云接口。
- `admin-gate.mjs` 使用官方 collaborator permission 端点，要求 permission=admin + numeric user ID 匹配，不接受 write/maintain；403/404/429/超时/身份不一致皆拒绝。只允许 main workflow_dispatch，拒绝所有 rerun。官方 permission 响应中 user 不一定带 permissions.admin，不能误用列表端点的字段结构。
- 当前 repo private 已核实；组织套餐查询本环境 gh 返回 Forbidden，connector 不支持组织端点。因此不声称查到套餐；整个设计不依赖 private required-reviewers、付费 attestation。
- `verify-request.mjs` 只做固定 issuer、RSA 签名、audience 摘要绑定与身份/有效期验证；没有生产执行功能。`receiver.mjs` 固定无参数，读取 root0700 `/etc/competition-release` 下的 policy.json/request.json/request.jwt，验证后报告 SnapshotOperationDenied，exit78。不扫描 OSS、不执行 SQL/systemctl、不保存“部署成功”回执。
- `approval-gate.mjs` 预留两人互批纯状态转换：同 requestId/digest/target、不得自批、重复 run/过期/撤销/替换拒绝。后续必须接入锁内原子账本、跨请求 consumed nonce/run 全局账本和签名事件后才可用；本次不安装任何审批政策。
- 尚未实现/启用：签名 JWT 发出、STS 兑换、OSS 上传/下载、固定命令调用、持久接收账本、双人批准工作流、生产激活器。不能把本 PR 说成已经接通了一键部署。下一阶段须在云侧合同复核且阻断独立解决后审查完成这些组件，不能简单把 exit78 改为成功。
- plan 构建输出暂留 runner，未上传 GitHub artifact（既有配额限制未解除），因此现在也不是持久交付。没有云凭据时不执行重型构建来假装产物已可上线。

测试：`node --test deploy/release/*.test.mjs`（Node22.23.3），`node scripts/check-docs.mjs`，`git diff --check`。纯验证 fixture 不是真实 GitHub OIDC、云权限或生产验收。

## 固定云侧合同（候选，不在本 PR 应用）

- issuer：`https://token.actions.githubusercontent.com`；STS audience：`sts.aliyuncs.com`。
- OIDC 自定义 subject 模板：`include_claim_keys=[repo,context,job_workflow_ref]`。真实 subject 必须核对；RAM 条件 StringEquals 的 oidc:aud 为上述值，oidc:sub 为受审最终 reusable workflow 完整提交的精确 subject。不支持任意 wildcard 分支/工作流。
- 上传 role：只 Allow oss:PutObject/GetObject 到 `acs:oss:*:<ACCOUNT_ID>:aicompetitions/_competition-releases/v1/*`。
- invoke role：只 Allow ecs:InvokeCommand 到 `acs:ecs:cn-heyuan:<ACCOUNT_ID>:command/<COMMAND_ID>` 与 `acs:ecs:cn-heyuan:<ACCOUNT_ID>:instance/<INSTANCE_ID>`，StringEquals ecs:CommandRunAs=root。只读 DescribeInvocations/DescribeInvocationResults 同资源；不附 FullAccess。
- 固定命令内容候选：`exec /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/node /opt/competition-release-controller/receiver.mjs`。`EnableParameter=false`，CI 无 Create/ModifyCommand/RunCommand/SendFile 权限。当前 receiver 是验证并拒绝执行的版本，不得宣传成生产安装器。
- 接收器代码：root 所有、应用不可写的 `/opt/competition-release-controller/`；策略/请求：`/etc/competition-release/` root0700，文件0600。后续批准账本目录 `/var/lib/competition-release/` root0700，锁内原子更新，不与应用 cache 混用。
- 将来接通时，已核实两位 actor_id 204656371/243102818 同时固化到 root 策略，approve 必须来自另一位；发起人动作计作本人意图。GitHub API 实时 admin 校验放在签名请求发出前，接收端绑定固定受审 workflow SHA；身份降权后的后续请求拒绝。不能把静态白名单单独声称为实时管理员验证。
- 来源 JWT 的审查前提：最终 reusable workflow 尚未新增，因此 job_workflow_ref/controllerSha 还不能填入真实云策略。不可使用本 PR 临时 SHA 配置生产信任再绕过代码审查。

## 真实验收与教程限制

生产演示必须由 proffitteoy 和 AnApple02 两个真实管理员分别发起/批准，不生成假第二人 JWT，不用同一账号模拟，不临时关闭双人规则。合成身份仅用于本地单元测试。需另一位管理员亲自操作，由用户协调；本任务未获联系第三方授权，不主动发消息。网页截图只能记录真实获准流程，不能以本地 fixture 当线上成功。现有被拒快照动作仍不得由新 receiver 执行来规避。
