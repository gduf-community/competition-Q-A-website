# 安全

**Generated At:** 15/05/2026, 18:28:40
**风险等级:** 严重

## 评估摘要

本次代码安全分析发现了一些关键的安全风险，主要集中在用户权限管理、文件上传处理以及富文本内容的安全防护上。这些问题可能导致未经授权的用户执行敏感操作、窃取数据或注入恶意内容，对平台的数据完整性和用户信任构成严重威胁。

## 发现的安全问题 (5)

### 1. 任何人都可以未经授权审批或删除报名和问答内容

- **类别:** Authentication & Authorization
- **严重性:** 严重
- **文件:** src/actions/applications.ts, src/actions/questions.ts
- **行数:** 60-70 (reviewApplicationAction), 73-85 (bulkReviewApplicationsAction) in applications.ts; 80-138 (all question actions) in questions.ts

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 在处理报名审核（`reviewApplicationAction`, `bulkReviewApplicationsAction`）和问答管理（如回答问题、添加评论、采纳答案、管理问题、删除问题/回答/评论等）的后台操作时，代码将用户的角色和权限范围（`sessionUser.role`, `sessionUser.scopedCompetitionIds`）传递给了内部服务。然而，在这些操作的入口点，并没有明确检查当前登录用户是否真的有权对『特定比赛』的『特定报名』或『特定问题』执行这些敏感操作。这意味着，如果内部服务层没有进行严格的权限验证，任何已登录的用户都可能通过伪造请求，对不属于自己管理范围的报名进行审批、驳回，或者删除其他用户的问答内容。这就像是任何一个进入大楼的人，都可以随意打开所有办公室的门，修改或销毁里面的文件。

**建议修复:** 在所有涉及敏感操作的入口点（例如 `reviewApplicationAction`、`moderateQuestionAction`、`deleteQuestionAction` 等），除了验证用户是否登录外，还必须增加明确的权限检查 (WHAT TO DO)。这能确保只有被授权的管理员才能对他们有权管理的比赛或内容执行操作，防止普通用户越权修改或删除数据 (WHY IT PROTECTS)。如果没有这些严格的检查，任何登录用户都可能篡改比赛报名状态、删除他人的问题或回答，从而破坏平台的公信力，并可能导致数据丢失或错误 (WHAT HAPPENS WITHOUT IT)。

**Why this matters:** 这能保护您的平台数据不被未经授权的人随意修改或删除，维护平台的公平性和用户信任。

### 2. 任何人都可以通过富文本编辑器在页面中注入恶意代码

- **类别:** Input Validation & Sanitization
- **严重性:** 高
- **文件:** src/components/forms/rich-text-editor.tsx
- **行数:** 35-38 (useEffect), 50-52 (onInput)

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 富文本编辑器（`RichTextEditor`）允许用户输入带有格式的文本，但它直接使用 `innerHTML` 来设置和获取内容，并且依赖 `document.execCommand` 来执行格式化命令。这意味着，如果用户在编辑器中输入了恶意代码（例如 `<script>alert('XSS')</script>`），这些代码会直接被保存到数据库中。当其他用户查看包含这些恶意内容的页面时，恶意代码就会在他们的浏览器中执行。攻击者可以利用这种方式窃取用户的登录信息、劫持用户会话，或者在页面上显示虚假内容，严重损害用户隐私和平台安全。这就像是允许人们在公共留言板上随意涂写，其中可能包含危险的指令，而其他看到留言的人都会受到影响。

**建议修复:** 在保存富文本内容到数据库之前，必须在服务器端对所有用户提交的富文本内容进行严格的安全净化 (WHAT TO DO)。这能确保所有潜在的恶意代码（如 `<script>` 标签、`onerror` 事件等）都被移除或转义，从而防止攻击者通过注入恶意代码来攻击其他用户 (WHY IT PROTECTS)。如果没有这种净化，攻击者可以利用富文本编辑器在其他用户的浏览器中执行恶意脚本，窃取敏感信息，甚至完全控制用户的账户 (WHAT HAPPENS WITHOUT IT)。

**Why this matters:** 这能保护所有用户的隐私和数据安全，防止恶意攻击者利用平台传播病毒或窃取信息。

### 3. 任何人都可以上传危险文件或读取服务器上的任意文件

- **类别:** Input Validation & Sanitization
- **严重性:** 高
- **文件:** src/app/api/uploads/route.ts
- **行数:** 60-66 (GET endpoint), 100-106 (POST endpoint)

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 文件上传接口（`POST /api/uploads`）对上传文件的类型缺乏全面的限制，除了『经验文章封面』强制要求 PNG 格式外，其他类型的文件（如报名附件）没有明确的文件类型检查。这可能允许攻击者上传恶意文件，例如包含恶意脚本的 HTML 文件、可执行文件或服务器脚本文件。如果这些文件被存储在可公开访问的目录中，攻击者就可以通过访问这些文件来执行恶意代码，从而控制服务器或窃取数据。此外，文件下载接口（`GET /api/uploads`）虽然对文件路径进行了部分规范化（`normalizeUploadStorageKey`），但如果底层文件存储系统没有严格限制访问范围，攻击者仍可能通过构造特殊的文件名（例如 `../../../../etc/passwd`）来尝试读取服务器上的任意文件，获取敏感系统信息。这就像是允许任何人把任何东西放进您的保险箱，并且保险箱的钥匙可能被用来打开整个房子的门。

**建议修复:** 对所有上传的文件，在服务器端进行严格的文件类型、大小和内容验证 (WHAT TO DO)。只允许上传白名单中明确允许的文件类型（例如 PDF、图片等），并对文件内容进行扫描以检测恶意代码。同时，将上传的文件存储在非公开访问的目录中，并通过安全的机制（如数据库记录）来管理文件访问，而不是直接暴露文件路径 (WHY IT PROTECTS)。对于文件下载功能，确保 `readUploadedFile` 函数能够将文件访问严格限制在指定的上传目录内，防止任何形式的路径遍历攻击。如果没有这些保护，攻击者可以上传恶意文件，从而控制您的服务器、窃取敏感数据，或者利用您的服务器进行其他恶意活动 (WHAT HAPPENS WITHOUT IT)。

**Why this matters:** 这能防止攻击者利用文件上传功能来破坏您的服务器或窃取您的重要数据，保护整个平台的安全。

### 4. 任何人都可以通过浏览器查看未加密的报名草稿

- **类别:** Data Protection
- **严重性:** 中
- **文件:** src/components/competitions/application-form.tsx
- **行数:** 100-110 (useEffect), 112-123 (saveDraft)

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 报名表单（`ApplicationForm`）使用浏览器的本地存储（`localStorage`）来暂存用户的报名草稿。虽然这方便了用户，但 `localStorage` 中的数据是未加密的，并且可以被用户浏览器上的任何脚本访问。如果用户在草稿中输入了高度敏感的个人信息（如身份证号、银行卡号等），这些信息就可能被用户浏览器上运行的恶意扩展程序或通过其他方式注入的恶意脚本窃取。尽管报名表单中没有明确要求输入这些高度敏感信息，但如果未来业务扩展，或者用户自行输入，就存在数据泄露的风险。这就像是把您的个人日记本放在家门口的鞋柜里，虽然方便您随时取用，但任何进入您家的人都能轻易翻阅。

**建议修复:** 避免在本地存储（`localStorage`）中存储任何敏感的个人身份信息 (PII) (WHAT TO DO)。如果草稿中确实需要包含敏感信息，应考虑在服务器端进行加密存储，并在用户需要时通过安全通道获取。对于非敏感的草稿数据，可以继续使用本地存储，但要明确告知用户其安全性限制 (WHY IT PROTECTS)。如果没有这种保护，用户的敏感信息可能会被恶意软件或攻击者从浏览器中窃取，导致隐私泄露 (WHAT HAPPENS WITHOUT IT)。

**Why this matters:** 这能保护用户的个人隐私，避免敏感信息在用户不知情的情况下被泄露。

### 5. 开发环境的管理员账户可能被意外暴露

- **类别:** Configuration & Dependencies
- **严重性:** 低
- **文件:** src/app/(dashboard)/admin/layout.tsx
- **行数:** 13-14

**由 Zeabur Agent 深入分析您的 GitHub 项目，在潜在风险成为问题前，主动发掘并提供修复建议。:** 在管理员后台的布局文件（`src/app/(dashboard)/admin/layout.tsx`）中，存在一个检查 `process.env.MVP_SESSION_ROLE` 或 `process.env.MVP_SESSION_USER` 环境变量的逻辑。这些环境变量通常用于开发或测试环境，允许开发者在没有完整认证流程的情况下模拟管理员身份。如果这些环境变量在生产环境中被错误地配置或保留，攻击者可能会利用它们绕过正常的登录和权限检查，直接获得管理员权限。这就像是您在建造房子时，为了方便工人进出，留了一扇没有锁的后门，但忘记在房子建好后把它锁上。

**建议修复:** 确保在部署到生产环境时，所有用于开发或测试的特殊环境变量（如 `MVP_SESSION_ROLE` 和 `MVP_SESSION_USER`）都被移除或设置为无效值 (WHAT TO DO)。这能防止攻击者利用这些后门绕过正常的安全机制，确保只有通过标准认证流程的用户才能访问管理员功能 (WHY IT PROTECTS)。如果这些环境变量在生产环境中被激活，任何知道它们存在的人都可能轻易获得管理员权限，从而完全控制您的平台 (WHAT HAPPENS WITHOUT IT)。

**Why this matters:** 这能堵住一个潜在的后门，确保您的管理员后台只有授权人员才能访问，防止平台被恶意控制。

## 一般建议

1. 实施严格的服务器端权限验证：对于所有涉及修改、删除或审批的敏感操作，除了验证用户是否登录外，还必须在服务器端进行细致的权限检查，确保用户对目标资源拥有操作权限。
2. 对所有用户输入进行安全净化：特别是富文本编辑器中的内容，在保存到数据库之前和显示给用户之前，都必须进行严格的 HTML 净化，移除所有潜在的恶意脚本和标签。
3. 加强文件上传和下载的安全控制：对上传文件的类型、大小和内容进行严格的白名单验证，并将其存储在非公开访问的目录中。文件下载时，确保文件路径不能被篡改以访问系统其他文件。
4. 避免在客户端存储敏感信息：如果业务需要，应在服务器端加密存储敏感数据，并通过安全的 API 接口进行访问，而不是直接存储在浏览器的本地存储中。
5. 审查并移除生产环境中的开发/测试配置：在部署到生产环境之前，务必检查并移除所有用于开发或测试的特殊环境变量和配置，防止它们成为安全漏洞。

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

**原始产生时间:** 15/05/2026, 18:15:37
