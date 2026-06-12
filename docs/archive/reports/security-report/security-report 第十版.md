# 安全

**Generated At:** 17/05/2026, 15:57:11
**风险等级:** 高

## 评估摘要

本次代码安全分析发现了一些重要的安全风险，主要集中在权限管理和后端接口访问控制方面。其中，管理员审核功能存在权限越界风险，可能导致低权限管理员操作不属于自己的比赛报名；同时，管理员后台的数据接口也存在未经授权访问的潜在风险。文件上传和下载的配置也需要严格管理。这些问题可能导致敏感数据泄露或被篡改。

## 发现的安全问题 (3)

### 1. 任何人都可以审核他们无权管理的比赛报名

- **类别:** Authentication & Authorization
- **严重性:** 高
- **文件:** src/actions/applications.ts
- **行数:** 100-119

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 在 `reviewApplicationAction` 这个功能中，允许管理员审核比赛报名。但是，它只检查用户是否是“管理员”角色（例如，`competition_admin` 角色），而没有进一步检查该管理员是否有权管理 *特定* 比赛的报名。这意味着，一个被授权管理某个特定比赛的管理员，可能会利用这个漏洞，去审核其他他们本不应该接触的比赛报名。这就像一个部门经理可以批准其他部门的员工申请一样，完全绕过了权限限制，可能导致比赛报名数据被错误处理或滥意修改。

**建议修复:** 在审核报名时，除了检查用户是否是管理员，还需要额外检查该管理员是否有权管理当前报名所属的比赛（WHAT TO DO）。这可以通过在 `assertCanReviewApplicationsBySession` 之后，增加调用 `assertCanReviewApplications(actor, application.competitionId)` 来实现，确保只有被授权的管理员才能处理特定比赛的报名（WHY IT PROTECTS）。如果没有这个额外的检查，任何具有“比赛管理员”角色的用户都可以修改或取消他们不负责的比赛报名，导致数据被错误处理或滥用（WHAT HAPPENS WITHOUT IT）。

**Why this matters:** 这能确保每个管理员只能管理自己负责的比赛，维护比赛数据的完整性和安全性。

### 2. 任何人都可以查看管理员后台的敏感数据

- **类别:** Authentication & Authorization
- **严重性:** 严重
- **文件:** src/app/(dashboard)/admin/page.tsx
- **行数:** 100

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 管理员后台页面 (`/admin`) 会从一个后端接口 (`/api/admin/dashboard`) 获取数据来展示比赛总数、报名总数、用户总数等敏感信息。虽然前端页面有登录和角色检查，但如果这个后端接口本身没有进行严格的身份验证和权限检查，那么任何知道这个接口地址的人，即使没有登录或不是管理员，也可以直接访问这个接口，获取到所有后台统计数据。这就像一个没有锁的保险箱，虽然保险箱放在了只有管理员能进入的房间里，但只要知道保险箱的密码（接口地址），任何人都能直接打开并查看里面的所有文件。

**建议修复:** 确保 `/api/admin/dashboard` 这个后端接口在处理请求时，首先验证请求者的身份，并检查他们是否具有管理员权限（WHAT TO DO）。这可以通过在接口代码中添加 `getSessionUser()` 和 `isAdminRole()` 等检查来实现，确保只有经过授权的管理员才能获取这些数据（WHY IT PROTECTS）。如果没有这些服务器端的检查，攻击者可以绕过前端的登录界面，直接访问接口，窃取所有后台的运营数据，严重损害平台的安全和信任（WHAT HAPPENS WITHOUT IT）。

**Why this matters:** 这能防止未经授权的人员获取到平台的关键运营数据，保护平台的商业秘密和用户隐私。

### 3. 错误配置可能导致敏感文件被公开下载

- **类别:** Configuration & Dependencies
- **严重性:** 中
- **文件:** src/app/api/uploads/route.ts
- **行数:** 30-45

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 文件上传和下载功能 (`/api/uploads`) 允许通过配置一个名为 `UPLOAD_PUBLIC_DOWNLOAD_SCOPES` 的环境变量来指定哪些类型的文件可以公开下载。虽然代码中已经明确将“报名附件”等敏感文件类型设置为“始终私有”，并且对可公开的范围进行了限制，但如果未来不小心修改了代码，将敏感文件类型加入到可公开的候选范围，或者在环境变量中错误地配置了其他敏感范围，就可能导致这些本应私密的文件被任何人下载。代码中虽然有警告日志，但在生产环境中，这些警告可能不会被及时发现和处理。这就像一个图书馆，虽然大部分书籍都需要借阅证，但如果管理员不小心把一些秘密档案也放到了“公开阅览”的区域，并且没有及时发现，那么任何人都可以随意查阅这些档案。

**建议修复:** 严格审查和限制 `UPLOAD_PUBLIC_DOWNLOAD_SCOPES` 环境变量的配置，确保它只包含确实需要公开的文件类型（WHAT TO DO）。同时，在部署流程中增加自动化检查，确保敏感文件类型（如“报名附件”）永远不会被错误地添加到 `PUBLIC_DOWNLOAD_SCOPE_CANDIDATES` 列表中，并且环境变量中不会出现意外的配置（WHY IT PROTECTS）。如果没有这些严格的控制和检查，一旦配置错误，敏感文件可能会被公开访问，导致用户隐私泄露或数据滥用（WHAT HAPPENS WITHOUT IT）。

**Why this matters:** 这能确保只有你明确允许的文件才能被公开访问，保护用户的私密信息不被意外泄露。

## 一般建议

1. 对所有后端接口进行严格的身份验证和权限检查，不仅仅依赖前端的保护。
2. 在执行敏感操作（如审核）时，除了检查用户角色，还要检查用户是否有权操作特定资源（例如，某个比赛的报名）。
3. 对环境变量和配置进行严格管理和审查，特别是在涉及文件访问权限的配置上，避免因配置错误导致安全漏洞。
4. 定期进行安全审计和代码审查，以发现和修复潜在的漏洞。

## 分析信息

**分析文件数量:** 53
**分析文件:**
- src/actions/applications.ts
- src/actions/questions.ts
- src/app/(auth)/forgot-password/page.tsx
- src/app/(auth)/layout.tsx
- src/app/(auth)/sign-in/page.tsx
- src/app/(auth)/sign-up/page.tsx
- src/app/(dashboard)/admin/layout.tsx
- src/app/(dashboard)/admin/page.tsx
- src/app/(dashboard)/layout.tsx
- src/app/api/applications/route.ts
- src/app/api/competitions/route.ts
- src/app/api/questions/route.ts
- src/app/api/uploads/route.ts
- src/app/clubs/page.tsx
- src/app/competitions/[id]/page.tsx
- src/app/competitions/page.tsx
- src/app/hall-of-fame/page.tsx
- src/app/layout.tsx
- src/app/loading.tsx
- src/app/me/achievements/page.tsx
- src/app/me/applications/page.tsx
- src/app/me/hall-of-fame/page.tsx
- src/app/me/layout.tsx
- src/app/me/page.tsx
- src/app/me/profile/page.tsx
- src/app/not-found.tsx
- src/app/notifications/page.tsx
- src/app/page.tsx
- src/app/profile/[id]/layout.tsx
- src/app/profile/[id]/page.tsx
- src/app/team/page.tsx
- src/components/admin/admin-data-table.tsx
- src/components/admin/application-review-dialog.tsx
- src/components/admin/experience-review-dialog.tsx
- src/components/admin/hall-of-fame-edit-dialog.tsx
- src/components/app-sidebar.tsx
- src/components/competitions/application-form.tsx
- src/components/competitions/application-status-timeline.tsx
- src/components/competitions/competition-card.tsx
- src/components/competitions/competition-detail-header.tsx
- src/components/competitions/competition-experience-section.tsx
- src/components/competitions/competition-filter-bar.tsx
- src/components/competitions/competition-hall-of-fame-section.tsx
- src/components/competitions/competition-status-badge.tsx
- src/components/forms/file-upload.tsx
- src/components/forms/rich-text-editor.tsx
- src/components/logo.tsx
- src/components/marketing/clubs-activity-gallery.tsx
- src/components/marketing/clubs-detail-switcher.tsx
- src/components/marketing/clubs-hero.tsx
- src/components/marketing/clubs-join-guide.tsx
- src/components/marketing/clubs-overview.tsx
- src/components/marketing/home-club-preview.tsx

**原始产生时间:** 17/05/2026, 15:55:56
