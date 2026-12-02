# 第四轮：Web/API 契约治理

日期：2026-11-16。状态：本地独立交付，供第六轮统一集成；未推送、合并或部署。主账号 `proffitteoy`，Git 作者/邮箱沿各仓现有配置，未修改认证状态或全局配置。

## 基线、范围与方法

- API：`ccd72f93e7eced051142c48ac180a8787a28349a`；Web：`ffb93e90af5e3eda4bb50313e839f336059db737`。已用 GitHub 连接器和本地 fetch 双重核对最新 main。
- 两仓分支均为 `codex/governance-r4-contracts-20261116`，worktree 为 `F:/ai-data-competitions/.worktrees/governance-r4-api` 和 `governance-r4-ui`。
- 原 `api/`、`ui/` 的第一轮治理提交、未提交文档与其他 worktree 均保留；本轮从各自 origin/main 开始，不依赖第一、二、三轮本地修改。
- 阅读根 README、两仓 AGENTS、API docs/AGENTS、`.audit/` 首轮资料及相关模块文档。按真实调用和历史 diff 审计，采用 how、契约检查、code-audit 多视角和 oracle-first 的缺陷测试路线。只读子任务交叉核对命令与导出链路，主任务复核事实与最终改动。
- 重点覆盖官方获奖正式名单、更正、撤销、CSV/XLSX 导出和 BFF；旁查公开奖状层级、本人奖状成员路径、通用 SSR 读取和跨仓契约文件。没有声称全平台穷尽审计。
- 工具驱动验证沿用 characterization tests / Feathers 的方法；没有数据算法迁移，不编造完整 Golden Outputs。

## 1. 实际跨仓调用与所有权

```mermaid
flowchart LR
  P[Web 名单页面] --> H[列表 Hook / 查询状态]
  H --> B[同源 BFF]
  B --> G[API 服务身份 / Guard / 当前 grant]
  G --> R[官方获奖仓储 / 同一 confirmed 集合]
  R --> D[(PostgreSQL 事务与审计)]
  R --> S[API Zod DTO]
  S --> A[Web parseOfficialAwardList]
  A --> P
  P --> C[buildAwardCorrection]
  C --> B
  R --> E[CSV / XLSX 编码]
  E --> F[BFF 头部与签名检查 / 原字节流]
```

| 链路 | 生产者 | 消费者 / 边界 |
| --- | --- | --- |
| 单赛事名单 GET | API `src/app/api/admin/official-awards/competitions/[competitionId]/route.ts` → `officialAwardRequest` → `listOfficialAwards` → `officialAwardListDto` | Web `useOfficialAwardList` → `parseOfficialAwardList`；仅将显示所需字段适配为页面模型 |
| 更正 PATCH | API `awardPatchInput` → `changeOfficialAward` → 当前授权、CAS、快照与审计 | Web `buildAwardCorrection`：字段级三方合并，成员 create/update/remove，老师稳定 advisorId，expectedVersion 取最新版 |
| 撤销 POST | API `awardVoidInput` → confirmed→voided，保留审计与历史 | Web 显式 POST `/void`；名单和导出继续读同一有效集合 |
| 导出 GET | `exportOfficialAwards` 复用 `readOfficialAwards` 的授权/筛选/一致性快照；award/member 两视图 | BFF 校验规范 MIME/Disposition 和 CSV BOM/XLSX 前缀，保持原字节并传播取消；浏览器不使用 JSON 客户端解析文件 |
| 公开荣誉 / SSR | `/api/awards/years/...` 的分层分页 DTO，与官方事实名单独立 | `readAPI<T>` 和 gallery 类型；仅页面读取，不应并入官方名单权限模型 |

已核实的契约：

- 名单包含 competitionId/items/rowCount/summary/permissions/hasMore/nextCursor；没有赛事 facets、草稿数、lastUpdatedAt。已核实人数是 verifiedPersonCount，不是学生人次。
- API 可选/nullable Schema 与实际仓储序列化需区分：当前仓储显式输出 nullable 快照，Web 依赖这些字段。不能仅因 API Schema 容许省略就断言当前生产响应缺字段。
- 默认列表 limit=50、上限100；opaque cursor 绑定比赛/筛选/排序且保存微秒，不是页码。Web URL 保存筛选，cursor 保留在页面状态，改变筛选重新从第一页读取。
- API 输入 strict；未知/重复参数拒绝，兼容 year/awardYear、level/levelCode，但别名并用拒绝。导出不接受 cursor/limit，使用同一筛选/排序，超限413且不截断。
- 业务错误 `{code,message}`，409 表示版本/数据集冲突；BFF 自身404/403/502可能只返回 message，消费者必须保留状态码分支。现有名单、更正和导出回归覆盖这些区别，不强改全平台响应封装。
- Web 只负责能力白名单、Origin/Host、可信头转发、页面适配和传输；认证、对象/字段授权、当前 grant、业务状态、限流和持久审计归 API。

## 2. 问题、证据与实际治理

### P2：UUID 输入域被 Web 旧正则缩小（已修复）

API `awardUuid=z.uuid()` 接受大小写、v1–8 和 nil/max；Web `AWARD_UUID` 仅接受小写 v1–5。修前实际对拍显示 uppercase/v7 在 API Schema 通过，但四条官方名单/导出/更正/撤销 BFF 路径被拒绝；同一正则还用于本人奖状成员。

先提交失败用例，再将 Web 正则改为公开的 `z.regexes.uuid()`，移除自身首尾锚点后嵌入原有完整路径。保持路径、方法和 trusted/public 集合，不放宽到任意非空字符串。nil/max 只代表语法有效，不代表对象存在或具备权限。

真实 HTTP 在临时 PostgreSQL 中插入合法 v4/v7 赛事，以全局授权合成用户验证大小写路径，比较直接 API 与 BFF JSON，并下载空 CSV/XLSX。当前默认数据库 ID 为随机 v4，未声称现存数据普遍失效；此用例不证明所有 scoped grant 对大小写别名具有相同授权语义。

选择在现有校验层复用 Zod，并用实际 API Schema 对拍；不为一个输入域引入共享包或全量代码生成。

### P2：独立单仓测试不能可靠发现跨仓漂移（已治理）

历史真实 diff：Web `4937c78231bd5d12b9fe95b77ef610bdab1abcdc` 修正假 DTO、错误 PATCH 和按姓名合并老师；API `cf3f870` 补 permissions 并增加真实 Web 命令回归，`5559e35` 补老师快照防止更正丢失；Web `209f160` 独立增加真实文件前缀验证。这些是实际协议边界修复，不能只靠两侧编译通过判断兼容。

现有 API `security-http.test.ts` 已直接导入真实 Web 适配/命令函数，经 BFF 执行 GET→并发修改→409→重试→CSV/XLSX→撤销。本轮保留这一可靠机制，未错误宣称原项目没有契约测试。原默认 companion `2e0db19...` 已包含适配器；并非正在跳过当前默认用例。

新增无需 DB 的 `pnpm test:contracts`，仅新增一个测试文件和现有 package 命令：

1. 实际 API Schema 验证的完整合成实例 → JSON 往返 → 真实 Web `parseOfficialAwardList`，覆盖等级、来源、身份、null、权限、空结果和分页。
2. 真实 Web `buildAwardCorrection` 输出 → 实际 API `awardPatchInput`，覆盖新增/修改/移除、同名老师稳定 ID 和并发新增保留。
3. 真实 Web 查询构造器 → 实际列表/导出 Schema，覆盖中文、特殊字符及列表/导出筛选一致。
4. 实际 API UUID 域 → 真实 BFF 四条路径，覆盖合法/非法、错误方法、额外子路径和 public 拒绝。

显式绝对 `TEST_WEB_DIRECTORY` 为必填；缺目录、模块或必要导出失败，不允许跳过。API CI 在构建精确 companion 后必跑，并登记为全局测试。配置 companion 的原 HTTP 用例不再因为缺少名单模块而 t.skip；API-only 未配置模式仍明确跳过需要 Web 的用例。

修前真实 Web 对拍3/4，UUID 用例失败；修后4/4无跳过。回放 `4937c78` 前真实消费者 `55aff1532757a7bd739e67ba826595c5a9a09321` 的四个源模块，检查明确拒绝其缺少 parseOfficialAwardList。此历史重放验证能力缺失的拒绝，不冒充对该历史版本完整 UI/DB 运行。

### 受影响传输入口的安全证据（随修复完成）

UUID helper 变化使 BFF/proxy 依赖闭包变动，既有安全门禁要求当前 review。本轮先为实际 NextRequest/proxy/BFF 建行为 Oracle，再把原先重复的相同 private/no-store 值提取到现有 `web-transport.ts` 的单用途 `privateNoStoreHeaders()`。

仅替换原私有响应头，公开素材保留上游缓存，成功页面 handoff 不增加缓存头。两入口按实际职责添加精确 review；历史 baseline、regressionMatrix 和漏洞例外保持结构相同。不得将服务 Token 格式校验冒称认证，或将传输白名单当成业务授权。

安全机制登记和负向测试仅覆盖确有实现的能力；复核中发现布尔 Origin 谓词“被调用”不能证明拒绝，须以当前真实拒绝形态为信用前提，对忽略返回、反向条件及未知组合不授信。该检查仍是有限静态证据，不是通用 CFG 或权限正确性的完整证明。

## 3. 验证与环境影响

固定 Node22.23.3 / pnpm10.34.5，按各仓冻结锁文件从已有本机 store 安装。API Next16.4.1 / Web16.4.5。没有修改依赖版本、锁文件或业务数据库 Schema。

真实 HTTP 使用本轮新建的 PostgreSQL 数据目录 `.audit/r4-contracts/pg-data`，仅监听127.0.0.1:55464，harness随机建库、回放迁移并清理。没有连接现有开发/生产数据，未把生产凭据注入测试。临时服务在最终验证后停止；日志保留。

| 检查 | 最终结果 |
| --- | --- |
| 真实API Schema×当前Web函数 | 4/4，无跳过；旧UUID消费者3/4，历史55aff153因缺适配器明确失败 |
| 官方获奖真实DB/HTTP/BFF | 15/15，无跳过，缓存提取后的最终构建复跑通过 |
| Web传输/安全/注册流定向 | 41/41；缓存提取前Oracle15/15通过 |
| API权限回归、模块/配对CI规则 | 权限回归通过；CI规则14/14，无跳过 |
| 两仓框架、lint/模块边界、typecheck、build | 通过；API既有5条、Web既有2条lint warning |
| 两仓security:check | 对各自远端main基线通过；Web旧baseline/矩阵/漏洞例外不变 |
| API文档、两仓diff检查 | 通过；142 Markdown /145 reachable docs-assets |
| Web完整测试 | 166/167，无跳过；Windows symlink EPERM一项失败 |
| API完整单元 | 104/107，无跳过；Windows GeoIP fixture清理EBUSY三项失败 |

不能把完整 CI 声称为绿色。已记录的环境失败：

- API完整单元107项中104通过，3项GeoIP fixture在Windows删除当前临时目录时报EBUSY；相关源码和测试本轮未改。
- Web完整测试有既有ECS staging符号链接EPERM；未跳过或改写该测试。
- 远程CI、真实浏览器/真机、生产网络、真实对象桶和部署未执行。

本轮环境改变仅限本地隔离worktree依赖/构建产物和临时PostgreSQL；产品改动尚未发布，生产环境不变。

## 4. 提交、范围与第六轮集成

两仓分别提交，提交顺序保留失败Oracle、修复和治理证据，便于审阅：

| 仓库 | 提交 | 内容 |
| --- | --- | --- |
| Web | `37a4a98` | 失败UUID Oracle |
| Web | `0f97252` | UUID输入域修复及文档 |
| Web | `7209adf2c3333b918f64dd99e252ab940592bc8c` | 保持缓存协议、精确安全证据与负向回归；Web最终HEAD |
| API | `a7f6afd` | 独立Schema对拍Oracle及命令 |
| API | `a91aa167071377747718295cc6583e3617681996` | CI强制配对、最终Web pin、HTTP回归及规则文档 |
| API | 本报告所在提交 | 版本化治理报告，精确HEAD见根工作区 `.audit/r4-contracts/delivery.md` |

当前API三个companion引用均为Web `7209adf2c3333b918f64dd99e252ab940592bc8c`。该提交按用户要求尚未推送；远程checkout要待第六轮先交付Web，再运行API配对CI。不能将此本地pin描述成当前已可远程验收。

集成顺序：先将Web候选提交按主账号正常交付，使其完整SHA可供API CI checkout；随后集成API测试/门禁/报告。API工作流的三个companion位置（手动默认、runtime manifest、HTTP checkout）必须保持同一最终Web SHA。若第六轮通过cherry-pick/合并生成不同Web SHA，须一起更新三个位置，并对最终API/Web checkout重跑Schema及HTTP配对。当前只做本地交付，没有替用户推送。

改动集中于：Web UUID校验、现有传输缓存字面量/证据与相关测试；API新增Schema配对、CI登记/命令、真实UUID HTTP回归、configured companion失败语义和文档。API业务路由、授权、仓储、状态机、事务、文件编码及数据库迁移不变。

## 5. 对第三、第五轮的潜在影响

当前请求未给出第三/第五轮的具体任务清单，不能假定它们的实现。两个轮次均需核对以下实际交叉面：

- Web `web-transport.ts`、catch-all route、proxy；若其他轮次修改同文件，保留精确路径/方法/public边界与原缓存协议，并重跑新增Oracle。
- Web `scripts/check-security.mjs` 与 `.github/security-policy.json`；合并任何helper后闭包摘要会变化，review须针对最终源码重新核对，不能覆盖其他轮次证据或复制旧hash。
- API `.github/workflows/ci.yml`、`.github/ci/modules.json`、package脚本和HTTP大文件；若其他轮次整理CI/测试归属，保留强制配对步骤、显式companion和全局测试登记，避免漏跑/重复启动同一端口。
- DTO、权限、分页或导出若被其他轮次改动，先运行 `test:contracts`，再用最终两个构建运行真实HTTP。新的业务规则仍由API负责，不能把UI显示模型搬成数据库模型。

## 6. 后续持续风险

1. Web单仓CI没有私有API读取凭据，本轮未扩大权限或新增Secret。因此Web PR不会自动与最新API对拍；API固定companion只证明该SHA。统一集成与每次契约修改须显式配对，未来可在现有私有协调CI实现受控双向触发。
2. 两仓 `portal.ts/public-portal.ts/questions.ts` 当前归一化源码相同；applications、clubs、profiles、award-gallery、official-awards存在不同定义。有些是合理的生产者/显示模型差异，不能当作可机械去重对象。契约所有权与兼容规则仍需按模块持续验证。
3. 通用 `readAPI<T>` 仍只做TypeScript断言，不能用类型参数证明真实JSON形状；本轮未将所有模块改为运行时Schema。后续优先扩展实际高风险消费者的配对覆盖。
4. Schema合成实例和代表性UUID矩阵不是全输入域兼容性证明；实际DB序列化、权限、并发、文件与取消仍需要HTTP/DB测试，浏览器交互另验。
5. 当前官方名单DTO部分字段optional而Web期望显式null，实际仓储当前满足；未来省略字段的改动必须通过真实producer→consumer回归。API范围授权对字符串大小写的既有比较与游标绑定语义不在本轮重写；HTTP大小写用例仅覆盖全局授权身份，不宣称全部授权别名已规范化。
6. Windows的符号链接/临时目录清理失败需在Linux CI分别核验，不应通过删除测试或把环境失败包装成完整通过规避。

## 方法来源

- https://github.com/cursor/plugins/blob/main/pstack/skills/correct/SKILL.md
- https://github.com/pietz/skills/blob/main/skills/code-audit/SKILL.md
- https://github.com/pkuppens/skills/blob/main/skills/oracle-first-refactor/SKILL.md
- 本地how / api-contract-checker。本会话未提供的why/blast-radius技能由Git历史和实际调用图完成相应分析，未声称调用不存在的工具。
