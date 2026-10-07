### 文档信息

| 字段 | 值 |
|------|-----|
| **报告编号** | PT-2024-001 |
| **测试目标** | https://ai-data-competitions.cn |
| **测试时间** | 2024 年 12 月 |
| **测试类型** | 黑盒渗透测试（外部） |
| **测试范围** | Web 应用、API、认证系统 |
| **测试方法** | OWASP Top 10 / PTES 标准 |

---

### 一、目标画像

| 维度 | 信息 |
|------|------|
| **URL** | https://ai-data-competitions.cn |
| **应用名称** | 学院竞赛管理与问答平台 |
| **框架** | Next.js 14+（TurboPack 构建工具） |
| **认证系统** | Auth.js v5（NextAuth）+ Credentials Provider |
| **云平台** | Zeabur |
| **UI 框架** | Radix UI + Shadcn UI |
| **数据库** | PostgreSQL（推断） |
| **开放端口** | 443/tcp（仅 HTTPS，云平台限制） |

**安全头部：**
- `Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'`
- `X-Frame-Options: DENY`
- `X-Content-Type-Options: nosniff`
- `X-XSS-Protection: 1; mode=block`
- `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`

---

### 二、攻击面地图

```
https://ai-data-competitions.cn
│
├── /                          [200] 首页
├── /sign-in                   [200] 登录页面（CSR）
├── /sign-up                   [200] 注册页面（CSR）
├── /admin                     [200] 管理后台（CSR）
│
├── /api                       [401] ● 需 "X-API-Key" 头
│
├── /api/auth/
│   ├── /providers             [200] ○ 公开
│   ├── /csrf                  [200] ○ 公开
│   ├── /session               [200] ○ 公开
│   ├── /signin/credentials    [302] ○ 公开
│   ├── /register              [403] ● Origin 校验
│   └── /forgot-password       [403] ● Origin 校验
│
├── /api/competitions          [200] ○ 公开
├── /api/competitions/[uuid]   [200] ○ 公开
├── /api/questions             [405] ● Origin 校验
├── /api/uploads               [400] ○ 公开（需 fileKey）
├── /api/admin/users           [403] ● 认证+授权
├── /api/me                    [404]
│
└── /_next/static/chunks/
    └── *.js                   [200] ○ 前端 JS
```

**图例：** ○ = 可公开访问 | ● = 需认证/绕过

---

### 三、已确认漏洞

#### 🔴 高危

##### [VULN-01] 公开竞赛 API 泄露敏感运营数据

| 属性 | 值 |
|------|-----|
| **类型** | 敏感信息泄露 / 缺少访问控制 |
| **端点** | `GET /api/competitions`、`GET /api/competitions/[uuid]` |
| **CVSS 评分** | 6.5（CVSS 3.1：AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N） |
| **前提条件** | 无 |

**描述：**
竞赛列表和详情 API 无需任何认证即可访问，返回包含竞赛 UUID、创建时间、状态、描述、赛程、奖项设置等完整运营数据。

**复现步骤：**

```bash
# 1. 获取竞赛列表
curl -s https://ai-data-competitions.cn/api/competitions | python3 -m json.tool

# 2. 获取单个竞赛详情（UUID 从前一步获取）
curl -s https://ai-data-competitions.cn/api/competitions/3c3f766f-684f-46cb-b265-a686a9f3738b | python3 -m json.tool
```

**证据：**
```
GET /api/competitions → 200 OK
返回: {"competitions": [{id, title, description, status, createdAt, awards, schedule, ...}, ...]}
```
- 共 4 个竞赛记录
- 包含 UUID、完整描述、奖项配置、赛程安排

**修复建议：**
- 竞赛列表 API 仅返回必要的公开字段
- 敏感竞赛详情需认证后查看
- 实施接口级访问控制

---

#### 🟡 中危

##### [VULN-02] POST API Origin 校验存在逻辑缺陷

| 属性 | 值 |
|------|-----|
| **类型** | 安全控制缺陷 |
| **端点** | 所有 POST API（register/signin/forgot-password/questions） |
| **CVSS 评分** | 5.3 |
| **前提条件** | 无 |

**描述：**
所有 POST API 端点返回 `403 Forbidden` 并显示 `"Invalid request origin"`。即使发送正确的 `Origin:
https://ai-data-competitions.cn` 头，仍然被拒绝。这可能意味着 Origin 校验逻辑存在缺陷——可能额外检查了 CSRF token、Host
头或其他请求属性。如果该问题同样影响正常用户，会导致注册和登录功能不可用。

**复现步骤：**

```bash
# 正确 Origin 仍被拒绝
curl -X POST https://ai-data-competitions.cn/api/auth/register \
  -H "Content-Type: application/json" \
  -H "Origin: https://ai-data-competitions.cn" \
  -d '{"email":"test@test.com","password":"Test1234!","name":"test"}'

# 响应: 403 Forbidden
# {"error":"Invalid request origin"}
```

**尝试的绕过方式（全部失败）：**

| 方式 | 结果 |
|------|------|
| `Origin: https://ai-data-competitions.cn` | 403 |
| `Origin: null` | 403 |
| 无 Origin 头 | 403 |
| `Referer: https://ai-data-competitions.cn/sign-up` | 403 |
| `X-Forwarded-Host: ai-data-competitions.cn` | 403 |

**修复建议：**
- 审查 `assertSameOrigin` 函数逻辑
- 确认 Origin 校验在 Zeabur 代理环境下是否正确获取真实 Origin
- 考虑使用 `X-Forwarded-*` 头获取真实客户端 Origin

---

#### 🟢 低危

##### [VULN-03] 认证系统信息泄露

| 属性 | 值 |
|------|-----|
| **类型** | 信息泄露 |
| **端点** | `/api/auth/providers`、`/api/auth/csrf`、`/api/auth/session` |

**泄露内容：**

| 端点 | 泄露信息 |
|------|---------|
| `GET /api/auth/providers` | Provider 类型（credentials）、signin/callback URL |
| `GET /api/auth/csrf` | CSRF Token 值 |
| `GET /api/auth/session` | 用户会话状态（可用于用户枚举） |

**修复建议：**
- 生产环境限制 `/api/auth/providers` 的访问
- session 端点统一返回 401 而非 null

##### [VULN-04] 404 页面隐藏 HTML 注释

| 属性 | 值 |
|------|-----|
| **类型** | 信息泄露 |
| **位置** | 任何 404 页面 |
| **内容** | `<!--pHN538GjDNPFRmlohte19-->` |

**描述：**
404 页面包含一个 21 字符的隐藏 HTML 注释。该字符串仅包含 `[a-zA-Z0-9]`，不是标准 base64（21 字符不满足 4
的倍数）。可能是内部追踪标识符或其它用途。

---

### 四、攻击路径分析

```
                         ┌──────────────────────────┐
                         │    ai-data-competitions.cn │
                         └──────────────────────────┘
                                      │
              ┌───────────────────────┼───────────────────────┐
              ▼                       ▼                       ▼
     ┌────────────────┐    ┌──────────────────┐    ┌──────────────────┐
     │ 路径A: 公开端点  │    │ 路径B: 认证绕过    │    │ 路径C: Origin绕过  │
     │ 数据挖掘        │    │                  │    │                  │
     ├────────────────┤    ├──────────────────┤    ├──────────────────┤
     │✅ 竞赛列表/详情  │    │⚠ JWT伪造需       │    │❌ 多种绕过均失败   │
     │✅ 前端JS源码    │    │  AUTH_SECRET     │    │❌ null Origin失败 │
     │🔄 UUID枚举     │    │⚠ 黑盒不可行      │    │🔄 需深入JS分析    │
     └────────────────┘    └──────────────────┘    └──────────────────┘
              │
              ▼
     ┌────────────────┐
     │ 路径D: 文件上传  │
     ├────────────────┤
     │🔄 /api/uploads  │
     │  需有效fileKey  │
     │🔄 fileKey fuzz │
     └────────────────┘
```

---

### 五、测试统计

| 指标 | 数值 |
|------|------|
| 发送请求数 | ~60+ |
| 发现端点总数 | 18 |
| 公开端点 | 10 |
| 受保护端点 | 8 |
| 已确认漏洞 | 4 |
| 高危 | 1 |
| 中危 | 1 |
| 低危 | 2 |

---

### 六、修复优先级

| 优先级 | 漏洞 | 建议措施 |
|--------|------|---------|
| **P0** | VULN-01 公开 API 泄露 | 添加认证中间件，限制敏感字段返回 |
| **P1** | VULN-02 Origin 校验缺陷 | 审查并修复 assertSameOrigin 逻辑 |
| **P2** | VULN-03 认证信息泄露 | 限制 providers/csrf 端点公开范围 |
| **P3** | VULN-04 隐藏注释 | 移除或澄清用途 |

---

### 七、附录

#### A. 测试工具

- Python 3 + requests 库（自定义 HTTP 请求）
- curl（API 探测）
- 浏览器 DevTools（前端分析）

#### B. 测试时间线

| 阶段 | 内容 |
|------|------|
| 阶段一 | 被动信息收集、HTTP 头部分析 |
| 阶段二 | 端点枚举、API 发现 |
| 阶段三 | 漏洞验证、Origin 绕过尝试 |
| 阶段四 | 数据分析、报告编写 |

---
