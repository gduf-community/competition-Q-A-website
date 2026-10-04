> 历史归档：2026-10-04 整理。本文保留早期方案/记录，不作为当前实现或上线结论。现行说明见[替代文档](../../modules/安全中心.md)；返回[归档目录](../README.md)。

这个方案的定位应当是：

```text
安全中心不是反向代理，不直接拦截实时流量。
安全中心负责接收埋点日志，运行 WAF 规则引擎，生成风险告警，并提供管理员手动处置入口。
```

最终后台新增一个一级菜单：

```text
/admin/security
安全中心
```

下面三个标签页：

```text
1. 事件列表
2. 告警中心
3. 动作执行
```

---

# 一、整体定位

## 1. 事件列表

职责：汇报平台埋点日志。

它展示的是“发生过什么”，不直接判断攻击。

来源包括：

```text
登录失败
登录成功
注册成功
注册失败
权限拒绝
限流命中
CSRF / Origin 拒绝
上传失败
上传拒绝
后台管理操作
API 500
异常路径访问
用户高频请求
Cloudflare / WAF 日志，后期接
```

事件列表是安全中心的原始事实层。

---

## 2. 告警中心

职责：通报 WAF 规则引擎识别出的风险内容。

它展示的是“哪些事件组合起来形成风险”。

比如：

```text
同一 IP 10 分钟内登录失败 20 次
同一 IP 访问多个不存在路径
同一用户短时间上传多个异常文件
同一账号连续触发权限拒绝
大量请求命中 SQLi / XSS 规则
某后台接口短时间出现异常访问
```

告警中心不直接执行动作，只给出风险结论和建议。

---

## 3. 动作执行

职责：管理员手动控制处置动作。

动作包括：

```text
临时封禁 IP
解除封禁 IP
限制用户登录
限制用户上传
标记用户为风险账号
强制用户重新登录
降低某 IP / 用户的接口额度
忽略告警
确认告警
关闭告警
```

第一版不做自动执行。所有动作必须由管理员点击确认后执行。

---

# 二、推荐架构

```text
竞赛问答平台业务 API
        ↓
安全埋点 emitSecurityEvent()
        ↓
security_events 原始事件表
        ↓
WAF 规则引擎 / 风控规则引擎
        ↓
security_alerts 告警表
        ↓
管理员在后台手动处理
        ↓
security_actions 动作表
        ↓
应用侧执行器 / Redis 状态 / 数据库状态
        ↓
security_action_receipts 动作回执表
```

核心原则：

```text
事件列表 = 原始日志
告警中心 = 规则引擎判断结果
动作执行 = 管理员手动处置记录
```

---

# 三、后台页面设计

## 页面路径

```text
/admin/security
```

内部三个标签页：

```text
/admin/security?tab=events
/admin/security?tab=alerts
/admin/security?tab=actions
```

或者直接做三个子页面：

```text
/admin/security/events
/admin/security/alerts
/admin/security/actions
```

我建议用三个子页面，后期权限和数据加载更清楚。

---

# 四、事件列表设计

## 1. 页面功能

事件列表用于展示所有安全埋点事件。

表格字段：

```text
时间
事件类型
风险等级
来源
IP
用户
请求方法
路径
状态码
User-Agent
Request ID
详情
```

筛选条件：

```text
事件类型
风险等级
IP
用户 ID
路径
状态码
时间范围
来源 source
是否已生成告警
```

事件类型建议枚举：

```text
auth.login.success
auth.login.failed
auth.register.success
auth.register.failed
security.rate_limited
security.origin_rejected
security.permission_denied
security.upload_rejected
security.upload_failed
admin.user.updated
admin.competition.updated
api.error
request.suspicious_path
waf.rule_matched
```

风险等级：

```text
info
low
medium
high
critical
```

来源 source：

```text
app
middleware
auth
upload
admin
waf
cloudflare
```

---

## 2. 事件详情抽屉

点击一条事件，右侧弹出详情：

```text
基础信息
- event_id
- event_type
- source
- severity
- created_at

请求信息
- ip
- method
- path
- status
- user_agent
- origin
- referer
- request_id

用户信息
- user_id
- role
- session_id_hash

规则信息
- rule_id
- rule_name
- rule_message

原始数据
- metadata JSON
- raw JSON
```

注意：不要记录明文密码、Cookie、Authorization、完整 token。

---

# 五、告警中心设计

## 1. 告警中心的定位

告警中心展示的是 WAF 规则引擎识别出来的风险内容。

也就是说，告警不是一条原始日志，而是规则判断结果。

例如：

```text
事件：
10 分钟内 auth.login.failed 出现 23 次

告警：
疑似暴力破解登录
严重等级：high
影响对象：IP 1.2.3.4
建议动作：临时限制登录 30 分钟
```

---

## 2. 告警表格字段

```text
告警时间
告警类型
严重等级
状态
目标对象
触发规则
关联事件数
摘要
建议动作
最近发生时间
操作
```

状态：

```text
new        新告警
ack        已确认
resolved   已解决
ignored    已忽略
```

告警类型：

```text
brute_force_login
credential_stuffing
scanner_activity
suspicious_upload
permission_probe
csrf_probe
rate_limit_abuse
admin_anomaly
api_error_burst
waf_rule_burst
```

严重等级：

```text
low
medium
high
critical
```

---

## 3. 告警详情页

点击告警后展示：

```text
告警摘要
触发规则
风险解释
影响对象
关联事件时间线
证据列表
建议动作
当前处置状态
动作历史
```

示例：

```text
告警类型：brute_force_login
严重等级：high
影响对象：IP 1.2.3.4
触发规则：AUTH_LOGIN_FAIL_IP_BURST
规则条件：10 分钟内同一 IP 登录失败 >= 20
关联事件数：23
建议动作：限制该 IP 登录接口 30 分钟
```

---

# 六、WAF 规则引擎设计

这里的 WAF 规则引擎是旁路规则引擎，不是 inline 拦截器。

它从 `security_events` 中读取事件，识别风险，然后写入 `security_alerts`。

## 1. 第一版规则

### 登录爆破规则

```text
规则 ID：AUTH_LOGIN_FAIL_IP_BURST
条件：同一 IP 10 分钟内 auth.login.failed >= 20
等级：high
建议动作：rate_limit_ip_login
```

```text
规则 ID：AUTH_LOGIN_FAIL_USER_BURST
条件：同一 user/email_hash 10 分钟内登录失败 >= 8
等级：medium
建议动作：require_relogin / temporary_login_lock
```

---

### 扫描路径规则

```text
规则 ID：SCANNER_SENSITIVE_PATH
条件：访问 /.env、/.git、/wp-admin、/phpmyadmin、/actuator/env 等敏感路径
等级：high
建议动作：temporary_block_ip
```

```text
规则 ID：SCANNER_404_BURST
条件：同一 IP 5 分钟内 404 >= 30
等级：medium
建议动作：rate_limit_ip
```

---

### 权限探测规则

```text
规则 ID：PERMISSION_DENIED_BURST
条件：同一用户或 IP 10 分钟内 security.permission_denied >= 10
等级：medium / high
建议动作：mark_risk_user
```

---

### 上传异常规则

```text
规则 ID：UPLOAD_REJECTED_BURST
条件：同一用户 10 分钟内上传拒绝 >= 5
等级：medium
建议动作：temporary_upload_ban
```

```text
规则 ID：UPLOAD_SUSPICIOUS_FILE
条件：上传文件签名、MIME、扩展名不一致，或命中可疑后缀
等级：high
建议动作：manual_review
```

---

### API 异常规则

```text
规则 ID：API_ERROR_BURST
条件：同一路径 5 分钟内 500 >= 10
等级：medium
建议动作：notify_admin
```

---

## 2. 规则引擎执行方式

第一版建议用定时任务或 API 触发，不做复杂实时流处理。

```text
每 1 分钟扫描最近 10 分钟 security_events
根据规则生成或更新 security_alerts
同一目标 + 同一规则 + 同一时间窗口内合并为一个告警
```

去重逻辑：

```text
rule_id + target_type + target_value + window_start
```

避免同一个攻击一直刷出新告警。

---

# 七、动作执行设计

动作执行必须是管理员手动控制。

## 1. 动作列表

动作执行页展示：

```text
动作时间
动作类型
目标对象
来源告警
执行状态
执行人
过期时间
原因
回执
操作
```

动作类型：

```text
block_ip
unblock_ip
rate_limit_ip
rate_limit_user
upload_ban_user
remove_upload_ban_user
mark_risk_user
unmark_risk_user
force_logout_user
ignore_alert
resolve_alert
```

状态：

```text
pending
executing
success
failed
expired
rolled_back
```

---

## 2. 手动执行流程

```text
管理员打开告警
 ↓
点击“创建处置动作”
 ↓
选择动作类型
 ↓
填写原因和 TTL
 ↓
确认执行
 ↓
写入 security_actions
 ↓
调用应用侧执行器
 ↓
写入 security_action_receipts
 ↓
更新动作状态
```

第一版不要做自动处置。  
即使告警等级是 critical，也只生成建议动作，由管理员确认。

---

## 3. 动作执行器

执行动作时可以落到两个位置。

### 应用数据库

适合长期状态：

```text
mark_risk_user
upload_ban_user
force_logout_user
```

### Redis

适合临时状态：

```text
block_ip
rate_limit_ip
rate_limit_user
temporary_upload_ban
```

Redis key 建议：

```text
security:block:ip:{ip}
security:rate_limit:ip:{ip}
security:rate_limit:user:{userId}
security:upload_ban:user:{userId}
security:risk:user:{userId}
```

value：

```json
{
  "action_id": "xxx",
  "reason": "brute force login",
  "created_by": "admin_user_id",
  "created_at": "2026-06-01T16:00:00.000Z",
  "expires_at": "2026-06-01T16:30:00.000Z"
}
```

---

# 八、数据库设计

建议新增 5 张表。

## 1. security_events

原始事件表。

```sql
CREATE TABLE security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source TEXT NOT NULL,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info',

  ip TEXT,
  user_id TEXT,
  method TEXT,
  path TEXT,
  status INTEGER,
  user_agent TEXT,
  request_id TEXT,
  ray_id TEXT,

  rule_id TEXT,
  rule_message TEXT,

  metadata JSONB DEFAULT '{}'::jsonb,
  raw JSONB DEFAULT '{}'::jsonb,

  alert_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 2. security_rules

规则配置表。

```sql
CREATE TABLE security_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  rule_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  condition JSONB NOT NULL,
  suggested_action TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 3. security_alerts

告警表。

```sql
CREATE TABLE security_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',

  rule_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_value TEXT NOT NULL,

  summary TEXT NOT NULL,
  suggested_action TEXT,
  event_count INTEGER NOT NULL DEFAULT 0,

  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL,

  evidence JSONB DEFAULT '{}'::jsonb,

  acknowledged_by TEXT,
  acknowledged_at TIMESTAMPTZ,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 4. security_actions

动作表。

```sql
CREATE TABLE security_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_value TEXT NOT NULL,

  source_alert_id UUID,
  reason TEXT NOT NULL,

  status TEXT NOT NULL DEFAULT 'pending',
  ttl_seconds INTEGER,
  expires_at TIMESTAMPTZ,

  created_by TEXT NOT NULL,
  approved_by TEXT,
  executed_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

## 5. security_action_receipts

动作回执表。

```sql
CREATE TABLE security_action_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action_id UUID NOT NULL,
  executor TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  raw JSONB DEFAULT '{}'::jsonb,
  observed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

---

# 九、API 设计

## 事件接收

```text
POST /api/security/events
```

用于应用内部埋点写入。

请求：

```json
{
  "source": "auth",
  "event_type": "auth.login.failed",
  "severity": "medium",
  "ip": "1.2.3.4",
  "user_id": null,
  "method": "POST",
  "path": "/api/auth/callback/credentials",
  "status": 401,
  "user_agent": "...",
  "metadata": {
    "email_hash": "sha256:xxx",
    "reason": "invalid_password"
  }
}
```

---

## 事件列表

```text
GET /api/admin/security/events
```

支持查询参数：

```text
event_type
severity
source
ip
user_id
path
status
from
to
page
page_size
```

---

## 告警列表

```text
GET /api/admin/security/alerts
```

查询参数：

```text
alert_type
severity
status
target_type
target_value
rule_id
from
to
page
page_size
```

---

## 告警详情

```text
GET /api/admin/security/alerts/:id
```

返回：

```text
告警信息
关联事件
动作历史
规则详情
```

---

## 手动创建动作

```text
POST /api/admin/security/actions
```

请求：

```json
{
  "source_alert_id": "alert_id",
  "action_type": "rate_limit_ip",
  "target_type": "ip",
  "target_value": "1.2.3.4",
  "ttl_seconds": 1800,
  "reason": "同一 IP 10 分钟内登录失败 23 次"
}
```

---

## 执行动作

```text
POST /api/admin/security/actions/:id/execute
```

仅管理员可调用。

---

## 回滚动作

```text
POST /api/admin/security/actions/:id/rollback
```

仅管理员可调用。

---

# 十、前端交互设计

## 1. 安全中心首页

顶部放三张统计卡：

```text
今日安全事件数
未处理告警数
高危告警数
生效中的动作数
```

下方三个标签页：

```text
事件列表
告警中心
动作执行
```

---

## 2. 事件列表 Tab

组件：

```text
SecurityEventTable
SecurityEventFilter
SecurityEventDetailDrawer
```

主要操作：

```text
查看详情
复制 IP
复制 Request ID
查看关联告警
手动生成告警，后期可选
```

---

## 3. 告警中心 Tab

组件：

```text
SecurityAlertTable
SecurityAlertDetailDrawer
AlertEvidenceTimeline
SuggestedActionPanel
```

主要操作：

```text
确认告警
忽略告警
标记已解决
创建处置动作
查看关联事件
```

---

## 4. 动作执行 Tab

组件：

```text
SecurityActionTable
CreateSecurityActionDialog
ActionReceiptDrawer
RollbackActionButton
```

主要操作：

```text
创建动作
执行动作
回滚动作
查看回执
查看过期时间
```

---

# 十一、权限设计

安全中心必须单独设权限，不建议普通 admin 全部可操作。

建议权限：

```text
security.events.read
security.alerts.read
security.alerts.update
security.actions.read
security.actions.create
security.actions.execute
security.actions.rollback
```

角色建议：

```text
super_admin：
全部权限

security_admin：
查看事件、处理告警、执行动作

admin：
只读事件和告警，不能执行动作

reviewer：
无安全中心权限，或只读部分告警
```

动作执行必须记录：

```text
created_by
executed_by
rollback_by
reason
receipt
```
