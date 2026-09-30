# AGENTS.md

## 回答与协作

- 默认使用中文回答。
- 先遵守用户当前要求，再遵守本文件，再参考 `docs/`。
- 优先做最小可验证修改，不擅自大规模重构。

## 当前项目事实

当前仓库根目录已经承接了实际项目骨架：

- `src/`：当前项目源码主目录
- `public/`：当前项目静态资源
- `docs/`：项目产品与实施文档

当前项目定位：

**学院竞赛管理与问答平台**

不是普通论坛，不是通用 CMS，不是模板演示站。

## 目录角色

### 当前应优先修改的目录

- `src/app`
- `src/components`
- `src/lib`
- `src/contexts`
- `src/hooks`
- `public`
- `docs`

### 当前不应直接当作主项目修改的目录

以下目录目前是上游或参考来源，后续可删除，但默认不要继续在里面做业务开发：

- `shadcn-dashboard-landing-template-main`
- `launch-ui-main`
- `ui-main`
- `lucide-main`
- `sonner-main`
- `recharts-main`
- `fullcalendar-main`
- `dnd-kit-main`

如果需要从这些目录搬代码，应把代码复制到当前根项目结构后再改。

## 技术栈

- `Next.js`
- `TypeScript`
- `Tailwind CSS`
- `shadcn/ui`
- `TanStack Table`
- `React Hook Form`
- `Zod`
- `Recharts`
- `Sonner`


## 关键路由与组件分层

### 当前主路径

- `/`
- `/competitions/**`：比赛、报名与问答
- `/clubs/**`：社团展示与公开内容
- `/awards/**`、`/hall-of-fame`、`/profile/**`：成果与人物展示
- `/me/**`：个人资料、报名、成果、经验、名人堂资料与社团内容工作台
- `/sign-in`、`/sign-up/**`、`/forgot-password`、`/reset-password`
- `/admin/**`：业务管理、分析、社团审核与安全中心

当前根项目已清理模板演示路由，仅保留与竞赛平台 MVP 相关页面。

### 组件分层

- `src/components/marketing`：学生门户与首页展示
- `src/components/competitions`：竞赛与报名业务组件
- `src/components/admin`：后台业务组件
- `src/components/shared`：跨页面复用组件
- `src/components/forms`：表单与上传组件
- `src/components/profile`：个人中心与公开资料组件
- `src/components/questions`：问答组件
- `src/components/clubs`、`src/components/clubs-admin`：社团展示与内容管理
- `src/components/security`：安全中心组件
- `src/components/ui`：`shadcn/ui` 底座组件

新增业务组件时，优先放到以上目录，不要继续把业务组件塞回模板演示目录。

## 命令入口

根项目统一使用 Node.js `22.23.3` 与 pnpm `10.34.5`（与 Zeabur 已核对的生产工具链一致），使用唯一 `pnpm-lock.yaml` 做冻结安装。

当前根项目已具备以下脚本定义：

- `dev`
- `build`
- `start`
- `lint`
- `typecheck`
- `test`
- `test:permissions`
- `ci`
- `db:migrate:sql`

执行前先确认依赖是否已安装。

## 当前阶段约束

- 项目已进入现有业务闭环的稳定、治理和运营完善阶段，不再以纯前端 Mock 为默认目标。
- 报名链路、审核工作台和比赛门户仍是核心；社团、成果、问答、分析与安全能力应沿用现有权限和状态边界。
- 首页可做展示增强，但后台页不要引入营销化特效。
- 新增路由、角色、迁移或环境约束时，同步更新现行文档；不要把模板演示语义带回业务代码。

## GitHub Review

以下规则适用于针对 GitHub PR、提交区间或远程分支差异启动的正式 Review；普通开发任务不因此自动扩大为全仓审计。

- Review 开始时必须先读取 `docs/AI边界与安全评审提示词.md`，并默认采用其中的“增量改动评审提示词”。
- 先确认 base/head、真实 diff、`git status --short` 和与改动直接相关的现行文档，再沿调用链检查路由、Server Action、服务、仓储、Schema、前端调用和测试。
- 每次 Review 都必须检查产品与业务边界、权限继承、对象归属、平行入口、安全响应头和接口契约，不能只审 diff 中出现的局部代码。
- 涉及认证与会话、状态机、上传下载、数据库迁移、配置与密钥或安全中心时，必须追加该文档中的对应专项提示词。
- Review 默认只读。除非用户明确要求修复，否则不得修改代码、提交、推送、部署或执行生产写操作。
- Findings 必须给出文件路径和精确行号，并区分本次改动引入的问题、既有问题、疑似风险和待生产验证事项。
- 代码、文档、测试、本地运行、CI 与生产证据必须分层陈述；不得用 lint、typecheck、build 或单元测试通过代替运行时或生产安全结论。

## 文档同步

涉及产品范围、模板策略、组件策略时，优先参考：

- `docs/README.md`
- `docs/项目定位与需求基线.md`
- `docs/技术选型与模板映射.md`
- `docs/组件选型与分层策略.md`
- `docs/页面结构与用户流程.md`
- `docs/MVP与迭代路线.md`
- `docs/视觉与交互规范.md`
