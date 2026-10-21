# Release / Deploy 管理员入口与云侧合同

推荐：私有 API 仓库的 workflow_dispatch → 无生产凭据构建 → GitHub OIDC 短期上传角色 → 现有 aicompetitions 桶独立 _competition-releases/v1/ 前缀 → 固定云助手 CommandId 唤醒 ECS 接收器。无 Enterprise/KMS/新实例/长期 AccessKey/SSH key。新独立工作流只支持管理员构建计划；生产操作被明确阻断。现场被拒的 --preflight-backup 不得通过此路径执行。

## GitHub

- 控制入口仅在 gduf-community/competition-Q-A-website。构建读取该私有仓库：GITHUB_TOKEN contents:read；读取本仓 CI 结果才增加 actions:read/checks:read。没有 contents:write/actions:write/packages/attestations 权限，不改 main/production。
- Web gduf-community/ai-data-competitions-ui 为已知公开仓库，匿名读完整固定 SHA 和公开检查结果，不需要跨仓 PAT；若未来变私有则停止，不能扩用本仓 GITHUB_TOKEN。届时单独审查限定两个仓库的 GitHub App 只读安装权限，不在本方案预先创建。
- 只有受审发布 job 申请 id-token:write，构建不获得云调用角色；同仓两个固定 SHA 的输入不是身份信任条件。
- 为 API 仓库配置 OIDC 自定义 subject，包含 repo、context(ref)、job_workflow_ref。分别把上传/调用步骤做成受审 reusable workflow，调用方固定到完整提交 SHA，RAM 信任精确匹配主仓/main/对应 reusable SHA。不要只允许宽泛 repo:* 或整个 main 的任意工作流；最终 subject 必须根据真实签名 claims 核对，不能猜旧版格式。
- 不依赖付费 private environment required-reviewer。由有仓库写权限的用户手动 dispatch；ECS 再核验签名 actor_id 是否在批准的发布人白名单。已选双人政策为固定 A/B 互为发起与批准：A 发起 B 批准，B 发起 A 批准；不是第三人发起再两人批准。两人已核实：proffitteoy（204656371）、AnApple02（243102818），两仓当时均为 admin。运行时仍检查当前 API 仓库 admin；静态名单不代表永久权限。状态机已接入持久批准账本并合成测试；未接入生产执行。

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

ECS 使用固定 GitHub issuer discovery/JWKS 验证签名、alg/kid、iss、aud、exp/nbf、repo/owner ID、main ref、精确 reusable workflow ref/SHA、run_id/run_attempt、获准 actor_id，禁止采用 JWT 自带 jku/x5u 任意地址。当前接收器校验事件固定 schema、目标身份、nonce、受信控制器身份及 plan 精确字节摘要后保存 root-only 批准回执。批准回执不是部署验收：后续目标暂存器仍须核对两 repo SHA、双向 manifest、包/SQL 摘要及所有字节，当前尚未实现该暂存器。JWT 必须在有效期内首次接收；过期停止，不延长 exp 或跳过验证。重试要同一包生成新接收授权并核对已有状态，不重建包或重跑迁移。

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


## 本次实现状态（离线代码，不是云端验收）

- 独立 `release-deploy.yml` 手动入口提供 plan / initiate / approve / revoke / deploy，deploy 永远 exit78。事件 job 固定调用受审控制器 f8763e152c7eeaa3f8484bec7aa93d2b1c6c31d8；该 SHA 是代码调用绑定，不代表云信任已配置。新增 `release-event.yml` 是必须按完整 SHA 调用的 reusable event job；它不接受任意脚本/SQL，不调用 ECS。普通 ci.yml 不变。
- `admin-gate.mjs` 在依赖安装前及签名事件发出前实时查当前 API repo admin，固定 proffitteoy/AnApple02 数字 ID；拒绝所有 rerun、403/404/429、身份不一致。Web 当时 admin 已核实，但本 job 的 GITHUB_TOKEN 只查询私有 API 仓库，不声称实时查询了另一仓权限。
- `publish-event.mjs` 用 GitHub OIDC 换上传专用 900 秒 STS，再对 v2 JSON 精确字节摘要申请独立 audience JWT。非秘密仓库变量必须显式开启 transport；云身份/变量本次均未创建。签名请求及 JWT 仅发私有 OSS，不写日志。
- 官方 `ali-oss@6.23.0` 固定为 devDependency，统一 pnpm-lock；原生 stsToken，固定广州 HTTPS、aicompetitions 和 release 前缀。SDK 自动重试为0，Put带Content-MD5与forbid-overwrite，GET回读哈希。权限/网络/未知写结果停止；重试只能先GET判断一致，不能覆盖不同内容。
- `upload-pair.mjs` 顺序上传已验证四文件再上传plan；这是可调用交付库，plan build job 尚未自动调用，避免给构建依赖代码过早开放生产调用权。两包构建一次，后续只传原字节。
- `receive-queue.mjs` 有界只读OSS事件拉取，最多400条list记录/10个未处理事件；过旧事件跳过、不删除，签名失效事件拒绝。同requestId/runId对应路径，plan摘要一致后，签名结果才进入账本。不保存原JWT或密钥到业务日志。
- `ledger.mjs` 使用root私有目录、独占锁、WAL、fsync、原子rename、全局nonce/run/request防重放；已批准仍生产关闭。可能提交的失败保留锁和WAL，inspectRecovery只读区分commit-present/prepare-not-committed/unknown，不自动删锁或重跑。合成异常注入不等于真实断电验收。
- 固定 receiver 无参数；读取root0700 `/etc/competition-release/policy.json`、现有root0600 OSS配置；验证GitHub JWKS和事件，记录批准后仍明确SnapshotOperationDenied/exit78。不执行SQL/systemctl或快照。
- OIDC不可仅按repo/main宽泛信任。reusable在任何checkout前，从固定GitHub HTTPS认证响应取job_workflow_sha并核对job_workflow_ref@完整SHA，只checkout自己的受审提交，不checkout调用方可能已改变的main。接收器精确pin该reusable；调用方workflow_sha可以不同。
- 尚未完成/未验证：云身份及receiver安装、真实OIDC/STS权限、构建到交付的隔离job接线、CloudAssistant调用与回执回传、目标包安全解压/全量验证、生产执行器、真实双人流程。不能简单删除exit78视为完成。

测试：`node --test deploy/release/*.test.mjs`，`node scripts/check-docs.mjs`，`git diff --check`。真实云验收不得用合成JWT替代。

## 固定云侧合同（候选，不在本 PR 应用）

- issuer：`https://token.actions.githubusercontent.com`；STS audience：`sts.aliyuncs.com`。
- OIDC 自定义 subject 模板：`include_claim_keys=[repo,context,job_workflow_ref]`。真实 subject 必须核对；RAM 条件 StringEquals 的 oidc:aud 为上述值，oidc:sub 为受审最终 reusable workflow 完整提交的精确 subject。不支持任意 wildcard 分支/工作流。
- 上传 role：只 Allow oss:PutObject/GetObject 到 `acs:oss:*:<ACCOUNT_ID>:aicompetitions/_competition-releases/v1/*`。
- invoke role：只 Allow ecs:InvokeCommand 到 `acs:ecs:cn-heyuan:<ACCOUNT_ID>:command/<COMMAND_ID>` 与 `acs:ecs:cn-heyuan:<ACCOUNT_ID>:instance/<INSTANCE_ID>`，StringEquals ecs:CommandRunAs=root。只读 DescribeInvocations/DescribeInvocationResults 同资源；不附 FullAccess。
- 固定命令内容候选：`exec /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/node /opt/competition-release-controller/receiver.mjs`。`EnableParameter=false`，CI 无 Create/ModifyCommand/RunCommand/SendFile 权限。当前 receiver 是验证并拒绝执行的版本，不得宣传成生产安装器。
- 接收器代码：root 所有、应用不可写的 `/opt/competition-release-controller/`；策略/请求：`/etc/competition-release/` root0700，文件0600。后续批准账本目录 `/var/lib/competition-release/` root0700，锁内原子更新，不与应用 cache 混用。
- 将来接通时，已核实两位 actor_id 204656371/243102818 同时固化到 root 策略，approve 必须来自另一位；发起人动作计作本人意图。GitHub API 实时 admin 校验放在签名请求发出前，接收端绑定固定受审 workflow SHA；身份降权后的后续请求拒绝。不能把静态白名单单独声称为实时管理员验证。
- 来源 JWT 的审查前提：最终 reusable workflow 为 `.github/workflows/release-event.yml`，必须独立审查完成后用精确提交填 job_workflow_ref/controllerSha。不可使用本 PR 临时 SHA 配置生产信任再绕过代码审查。

## 真实验收与教程限制

长期双人策略的真实验收必须由 proffitteoy 和 AnApple02 两个真实管理员分别发起/批准，不生成假第二人 JWT，不用同一账号模拟，不临时关闭双人规则。合成身份仅用于本地单元测试。需另一位管理员亲自操作，由用户协调；本任务未获联系第三方授权，不主动发消息。网页截图只能记录真实获准流程，不能以本地 fixture 当线上成功。现有被拒快照动作仍不得由新 receiver 执行来规避。


## 临时测试授权与无法保证的边界

长期策略始终双人互批。用户本次临时测试授权截止 2026-10-21 23:00 UTC（北京时间10月22日07:00），本代码未新增单人例外或关闭双签；到期不能据此发起操作。若需要例外须另审查确切版本/digest/目标/截止和自动失效规则，不能冒充双人验收。截图教程需真实流程后另开文档PR。

root/云账号owner可以修改接收器、策略和账本，本设计不声称对这些超级权限不可绕过。OSS前缀也不能隔离已有整桶业务key；篡改会导致验签/摘要失败，不保证可用性。仓库变量开关不是安全边界：实际边界是RAM固定reusable身份与root固定接收器。现有快照拒绝继续独立阻断，不由此工作流换路执行。

未提供自动崩溃修复或过期对象清理：任何不确定收据须检查WAL/账本与对象后单独批准恢复；旧queue记录多于上限时停止并报告，不扩权删除对象。原生SDK依赖必须离线打包进受审receiver交付物，不能在ECS在线安装或假定旧API runtime包含此devDependency。

本次无人值守边界：2026-10-21 17:00 UTC 后若严重阻塞导致网站故障，停止继续发布、只读自查，不自动发起修复；停止任务不等于关闭网站。17:00 前也只能按已批准且未被工具拒绝的路径回退代码。本离线实现不执行任何回退，不将临时授权写入永久策略。
