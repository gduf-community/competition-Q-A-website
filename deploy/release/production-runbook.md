# 生产执行手册：首次更新（固定配对）分步运行

本手册驱动 `production-helper.mjs` 把 9 阶段协议桥接到 ECS 现场 4 个一次性执行器。**仅覆盖固定首更**：API `6b1b9624…`、Web `23348060…`、目标实例 `i-f8zahg7wd8kz6t2rl25d`。任何其它版本/目标必须重新受审绑定，不绕过单次标记。

> 真实双人批准需 **proffitteoy 与 AnApple02 两位本人**各自在场签署。本手册不模拟第二人。

---

## 0. 前置条件（两人都确认后开始）

- 两人都在场；维护窗口已获准（约 **45–60 分钟**，含排空）。
- 批准参数必须满足：`initiator ≠ approver`；`expiresAt ≥ now + 3600s`；`rollbackBefore` 相应放宽；`codeRollbackApproved = true`。**不要用 900 秒的短窗**——排空可达 1320 秒 + 验收 300 秒 + QA 上限 780 秒。
- root SSH 免密已就绪：`ssh root@47.115.217.142`。
- shim 已安装并 SHA 锁定在 `/opt/competition-release-controller/production-helper.mjs`（root 0600，父目录 0700）。

## 0.1 先跑离线自测（每阶段前也建议）

```sh
ssh root@47.115.217.142 'node /opt/competition-release-controller/production-helper.mjs --self-test'
# 预期： {"offlineSelfTest":"passed","checks":32,"noDatabaseOrCredentialAccess":true,...}
```

## 0.2 公共变量与统一喂法（每条命令都用同一 requestId / releaseDigest）

```sh
REQ='{"version":1,"operation":"preflight","requestId":"<32 hex>","releaseDigest":"<64 hex>","target":"i-f8zahg7wd8kz6t2rl25d","migrations":[{"name":"0033_official_awards.sql","sha256":"adf835481a129bc85f52f32b2ec58875db8d3190358774e64a1827a5db7a95d8"},{"name":"0034_official_award_resolution.sql","sha256":"1087076e55ef0efa0d4077b3aee7dd7fcccd1a923f3dfcf2c764bd5a4c410b87"}]}'

# 统一喂法：把 operation 换成阶段名后，通过 stdin 送进远端 node。
run() { echo "$REQ" | jq --arg op "$1" '.operation = $op' | ssh root@47.115.217.142 "node /opt/competition-release-controller/production-helper.mjs --operation $1"; }
```
`requestId`/`releaseDigest` 由批准流程产出；全 9 阶段**必须逐字节相同**，否则账本对不上、shim 直接拒绝。

> 若机器上没有 `jq`，可手工把 `"operation"` 字段改成对应阶段名后直接 `echo '…' | ssh root@47.115.217.142 'node /opt/competition-release-controller/production-helper.mjs --operation <op>'`。

---

## 1. preflight（只读预检 + 建配置备份）

```sh
run preflight
```

**预期 stdout**（proof）：
```json
{"version":1,"operation":"preflight","requestId":"…","releaseDigest":"…","target":"i-f8zahg7wd8kz6t2rl25d","exitCode":0,"ok":true,"outcome":"complete","stageVerified":true,"schemaCompatible":true,"rollbackCompatible":true,"capacityVerified":true,"helperInventoryVerified":true}
```

**独立验证**（证据）：
```sh
ssh root@47.115.217.142 'cat /opt/competition-staging/first-update-switch-6b1b9624-20261021/preflight-backup.ok.json'
# 预期： {"passed":true,"noActivation":true}
ssh root@47.115.217.142 'ls /opt/competition-staging/first-update-switch-6b1b9624-20261021/backup/'
# 预期： competition-api.service competition-web.service competition-apps.slice formal-nginx.conf 00*.conf …
```

## 2. configBackup（读回配置备份，出摘要回执）

```sh
run configBackup
```
**预期 proof**：`receiptSha256` 为 64 hex、`noSecretsInReceipt:true`、`exclusiveCopy:true`。

## 3. drain（挂维护页 + 1320 秒排空 + 停 api/web）

```sh
run drain
```
**预期 proof**：`maintenanceVerified:true`、`writersStopped:true`、`activeUploads:0`。
> 此步最长约 1320 秒。结束后主站显示维护页，api/web 已停。

**独立验证**：
```sh
ssh root@47.115.217.142 'systemctl show competition-api.service --property=ActiveState,MainPID'
# 预期： ActiveState=inactive  MainPID=0
```

## 4. frozenBackup（排练 restore + 真实冻结快照）

```sh
run frozenBackup
```
**预期 proof**：`dumpSha256` 64 hex、`pg18:true`、`tocVerified:true`、`restoreRehearsalVerified:true`、`baselineVerified:true`、`writersStopped:true`。
> restore 排练是一次性的（`snapshot-validation --backup/--restore` 内置 `STAGING_ALREADY_EXISTS` + `BACKUP_TOO_OLD` 门槛，无法重放）。本阶段**不复跑排练**，而是复用 `/opt/competition-staging/awards-rehearsal-20261021/` 里 10-21 已完成的 `restore.complete.json`，并校验其 `scriptSha256` 与固定快照执行器 SHA 一致、source/target 为固定排练对；真实冻结快照仍由 `production-incremental --backup` 现场重新生成。

## 5. migrate（单事务 0033→0034，显式回执）

```sh
run migrate
```
**预期 proof**：`transactionCommitted:true`、`ledgerMode:"explicit-receipt"`、`schemaVerified:true`、`applied` 与 request 迁移一致。

**独立验证（可验证证据）**：
```sh
ssh root@47.115.217.142 "psql 'host=pgm-f8zslb4m48dj2i3r.pg.rds.aliyuncs.com dbname=competition_migrate_20261021 user=competition_runtime sslmode=verify-full sslrootcert=/etc/competition-public/rds-ca.pem' -Atc \"select count(*) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'official_award%'\""
# 预期： 7   （official_award* 七张表已建）
```
> 用宿主 `/usr/bin/psql`（14.24）连 PG18；不要用独立 PG18 客户端 psql（libpq 版本冲突）。

## 6. switchPair（激活新配对，维护页保留）

```sh
run switchPair
```
**预期 proof**：`pairVerified:true`、`effectiveConfigurationVerified:true`、`maintenanceRetained:true`、`oldPairRetained:true`。

## 7. accept（300 秒只读验收 + PSI 自采样）

```sh
run accept
```
**预期 proof**：`seconds>=300`、`realApplication:true`、`httpHealthy:true`、`highDelta/maxDelta/oomDelta/swapDelta/restarts` 全 0、`psiFullDeltaUs` 为 0..1000000 整数、`minAvailableMiB>=512`。

**独立验证**：
```sh
ssh root@47.115.217.142 'cat /opt/competition-staging/first-update-switch-6b1b9624-20261021/qa.ok.json'
# 预期： passed:true, observedSeconds>=300, newMemoryEvents:false
```
> ⚠️ 现场验收**未覆盖**真实认证上传与发信（`realAuthenticatedUploadTested:false`、`mailSent:false`）。协议只要求真实 loopback 健康，此点满足；是否追加真机上传/发信测试属另一审批事项，不在本 shim 逻辑内。

## 8. openIngress（公网恢复）

```sh
run openIngress
```
**预期 proof**：`nginxTestPassed:true`、`publicHealthy:true`、`onlyCompetitionVhost:true`。

**独立验证**：
```sh
curl -s -o /dev/null -w '%{http_code}\n' https://ai-data-competitions.cn/
# 预期： 200
```

## 9. 回滚路径（仅在已知切换完成后、代码补偿获批时）

```sh
run rollbackCode
```
**预期 proof**：`oldPairVerified:true`、`schemaCompatible:true`、`databaseUntouched:true`、`objectsUntouched:true`、`maintenanceRetained:true`。
> 代码补偿**不恢复数据库**、保留新表与对象、维持维护页；恢复公网需重新验证，不能自动掩盖故障。

---

## 遇到 `STOP_AND_INSPECT` 或 shim 非零退出怎么办

- 一律**只读自查**，**不盲重试**、不删 attempt/lock、不自动解锁。
- 看现场 STATE 目录里 `.started` 无 `.ok` 的阶段，人工判断是继续还是回滚。
- 未知切换/DDL 提交状态 → 只读调查；只有「已知切换完成 + 完整负向验收」才能走代码补偿。
- 任何不确定结果都保留恢复标记，另行批准恢复。

## 变更记录（本次交付）

- 新增 `production-helper.mjs`（9 阶段桥接 + `--self-test`）
- 新增 `production-helper.test.mjs`（`node --test` 离线覆盖）
- 本手册 `production-runbook.md`

> 合并 PR ≠ 上线。本 shim 与手册是受审源码；安装到 ECS、双人批准、真机执行需两位管理员本人操作。

## Node.js 22.24.0 前后端配套升级

- 两份工件必须使用同一 Node.js 22.24.0 构建、校验及启动。升级前记录两服务实际的 Node 路径、进程版本及前一对发布的版本，预先验证新二进制、配套工件和回退步骤。不要把仓库版本当作已核实的主机状态。
- 旧版 ECS 启动脚本严格要求 22.23.5。若两服务共用 `/usr/bin/node`，不要先替换共享二进制再重启旧工件。须在获准的同一发布窗口协调两服务的工件和 Node 切换；保留旧工件与其匹配的旧 Node 供应急回退。只回退工件、不回退其对应运行时，会导致旧服务拒绝启动。
- 切换后核对实际 Node 版本，复验 API 和 Web 健康检查。若须回退到旧 Node，请将安全修复恢复列为后续事项，不把应急回退当作已修复。
