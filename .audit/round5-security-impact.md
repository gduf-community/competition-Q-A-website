# 第五轮 API 安全继承影响附件

日期：2026-11-16。范围为社团创建/保存/状态命令响应的版本归属；官方获奖更正/撤销沿现有锁与 CAS 核查。本轮不修改授权矩阵、请求字段、Schema、迁移或安全门禁。

## 实际门禁结果

在 `codex/governance-round5-async-20261116`，以第一轮已提交 API `22a7d2a` 的完整 SHA 为受信 base，执行：

```powershell
$env:SECURITY_BASE_SHA = (git rev-parse 22a7d2a).Trim()
pnpm security:check
```

结果：**失败，22 个 new/affected entry 缺少当前闭包摘要对应的 security evidence**。日志保留于工作区 `.tools/round5-api-security.log`。这是本轮改动的真实集成门槛，不能描述为完整 CI 绿色；没有修改 `.github/security-policy.json` 的 baseline/reviews/例外，也没有放宽 checker 或把适用控制批量填成 not-applicable。

`club-repository.ts` 同时承载读写，`club-content-service.ts` 也被用户社团授权与迁移工具引用。当前门禁按整文件依赖闭包摘要计算，即使路由实现及其使用的仓储读函数不变，共享文件变化仍要求新证据。这不等于 22 个入口都产生了新的授权漏洞，也不等于可以忽略它们。

## 22 个受影响入口

| 入口 | 影响路径与应核对事项 |
| --- | --- |
| `scripts/migrate-club-workflow.ts` | 传递引用服务的图片校验；迁移主体未改，仍要求显式连接、写模式与回滚前置条件 |
| `src/app/api/admin/clubs/[clubSlug]/admins/route.ts` | 管理员列表读仓储；POST 为已退役入口，当前身份后 410 |
| `src/app/api/admin/clubs/[clubSlug]/contacts/route.ts` | 联系方式仓储的 GET/PUT；全局社团管理权限与现有输入、日志 |
| `src/app/api/admin/clubs/[clubSlug]/contents/[id]/archive/route.ts` | 状态命令共享包装器；对象社团、当前权限、状态与 revision |
| `src/app/api/admin/clubs/[clubSlug]/contents/[id]/offline/route.ts` | 同上，平台治理与社团范围下线权限保持 |
| `src/app/api/admin/clubs/[clubSlug]/contents/[id]/publish/route.ts` | 同上；发布仅确认本次事务行快照，立即重复命令仍不重复写日志 |
| `src/app/api/admin/clubs/[clubSlug]/contents/[id]/route.ts` | 重导出个人兼容 GET/PATCH/DELETE，恢复读取 DTO 与版本冲突 |
| `src/app/api/admin/clubs/[clubSlug]/contents/route.ts` | 重导出个人兼容 GET/POST，创建响应快照及更严格的创建重放条件 |
| `src/app/api/admin/clubs/contents/[id]/archive/route.ts` | 全局治理共享状态命令 |
| `src/app/api/admin/clubs/contents/[id]/offline/route.ts` | 全局治理共享状态命令 |
| `src/app/api/admin/clubs/contents/[id]/review/route.ts` | 退役审核入口，鉴权后 410 |
| `src/app/api/admin/clubs/contents/route.ts` | 平台治理只读列表，固定类型/状态与范围权限 |
| `src/app/api/admin/users/[id]/route.ts` | PATCH 传递引用社团授权服务；DELETE 实现未改，但同入口摘要变化 |
| `src/app/api/clubs/[slug]/contents/[id]/route.ts` | 公开仓储读取；发布资格、slug、素材资格与公开 DTO |
| `src/app/api/clubs/[slug]/contents/route.ts` | 公开分页列表；published、固定 slug、分页上界及公开 DTO |
| `src/app/api/clubs/[slug]/route.ts` | 静态社团元信息及公开联系方式读取 |
| `src/app/api/me/clubs/[clubSlug]/contents/[id]/offline/route.ts` | 个人兼容状态命令，与 admin 同服务/锁/版本 |
| `src/app/api/me/clubs/[clubSlug]/contents/[id]/publish/route.ts` | 同上，发布重放与命令快照 |
| `src/app/api/me/clubs/[clubSlug]/contents/[id]/route.ts` | GET/PATCH/DELETE；当前范围、可编辑状态与 CAS |
| `src/app/api/me/clubs/[clubSlug]/contents/[id]/submit/route.ts` | 退役送审入口，鉴权后 410 |
| `src/app/api/me/clubs/[clubSlug]/contents/[id]/withdraw/route.ts` | 退役撤回入口，鉴权后 410 |
| `src/app/api/me/clubs/[clubSlug]/contents/route.ts` | GET/POST；本轮创建快照与幂等重放保护 |

## 已核实的控制与缺口

本轮保留既有 HTTP Origin/CSRF、当前有效赋权、对象归属、行锁、状态/revision/xmin CAS、不可变正文对象及事务日志。官方获奖 `changeOfficialAward` 在 `official-awards-repository.ts` 持 award 行锁、检查 expectedVersion、同事务写加密审计；本轮未修改该服务端路径。

以下属于既有控制或证据缺口，需要第三/第四轮成果与第六轮集成时核对，**本轮没有修复，也没有据此声称已发生线上越权或资源耗尽**：

- 社团创建、PATCH、状态命令、联系方式 PUT 等使用 `request.json()`，没有像官方获奖 `readOfficialAwardJson` 那样的显式字节读取上界。Zod 字段长度不是实际 body 读取上界。
- `club-repository.ts` 的 `listClubContents`、`listContentsForReview` 没有数据库行数上界；公开列表已有 100 的上界，不应把两者混同。
- `admin/users/[id]/route.ts` 的 PATCH 显式 `requireCurrentAuthorization:true`，DELETE 没有该选项。静态检查所需的当前权限依据不能因 PATCH 的存在而信用给 DELETE；是否有其它当前控制需单独验证。
- checker 未登记社团各具体 Schema、仓储事务/CAS/日志实现的机制能力。缺少可达机制登记不等于实现不存在；若补登记，须审阅具体函数、对应 HTTP method 和负向测试，不能给整个普通 route/service 函数泛化授权信用。

## 第五轮可用行为证据

- 新确定性数据库测试：在真实 COMMIT 后、服务响应前插入另一笔真实保存，创建/保存/发布均只返回自己的提交 revision；下一笔携带旧 revision 保存必须 409。另有同创建命令在后续编辑后的重放拒绝测试。修前 4/4 失败，修后 4/4 通过。
- 完整 `node --import tsx --test tests/database/*.test.ts`：123/123 通过，无跳过。包括授权撤销/到期、日志失败回滚、社团并发保存/下线、官方更正/撤销并发及加密审计。
- 实际 HTTP `actual club and experience adapters retain ownership, conflict status and shared security headers`：1/1 通过，包含相同创建命令未变更时重放成功、变更后 409、GET 恢复、无权/过时版本拒绝、发布重试、退役 410 和安全响应头。
- 生产构建、lint/边界、typecheck 通过；完整测试中的两项既有 Windows 环境失败（bash 续期 fixture、文件 symlink EPERM）另行报告。测试工具与数据仅用于本地合成实例，不改生产环境。

这些结果是明确场景的行为证据，不能替代 22 入口全部控制的当前静态证明或独立安全审阅。第六轮应先合入第三/第四轮对应的边界治理，再在最终精确两仓提交上补真实当前证据、重新运行 security:check 及 DB/HTTP。不得覆盖其它轮 policy 改动，也不得直接接受本轮过时闭包摘要。
