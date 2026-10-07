# 持续性渗透测试 — 周期报告

## 周期信息

| 项目 | 详情 |
|------|------|
| **测试目标** | https://ai-data-competitions.cn/ |
| **当前周期** | 第 1 周期 |
| **每周期轮数** | 100 |
| **本周期新增已验证漏洞** | 0 个 |
| **累计已验证漏洞** | 7 个 |
| **累计执行步骤** | 100 个 |
| **报告生成时间** | 2026-06-07T18:02:24.266307 |


## 本周期漏洞发现

本周期未发现新漏洞。


## 累计漏洞汇总

| # | 漏洞标题 | 等级 | 类型 | 证据/URL | 状态 |
|---|---------|------|------|---------|------|


| 1 | [自动] SSRF | High | SSRF | /api/competitions | /api/competitions/list | 500 | ID | 🔎 需人工复核 |


| 2 | [自动] CSRF | Medium | CSRF | /api/questions | /api/competitions | /api/competitions/list | 500 | ID | 获取到 | ⚠️ 待验证 |


| 3 | [自动] 弱口令/暴力破解 | Medium | 弱口令/暴力破解 | https://ai-data-competitions.cn` | /ai-data-competitions | /api/competitions | / | ⚠️ 待验证 |


| 4 | [自动] 远程代码执行 | Critical | 远程代码执行 | /PATCH/DELETE | /api/competitions | /api/competitions/list | 500 | ID | 🔎 需人工复核 |


| 5 | [自动] SQL注入 | High | SQL注入 | /api/competitions/list | /api/competitions | 500 | SQLi： **重大突破！发现 `/api/competi | 🔎 需人工复核 |


| 6 | [自动] 认证绕过 | High | 认证绕过 | /api/competitions | /api/competitions/list | /sign-in | 500 | ID | 🔎 需人工复核 |


| 7 | [自动] 已知CVE漏洞 | High | 已知CVE漏洞 | /api/competitions | /api/competitions/list | /sign-in | 500 | ID | CVE-2025-2992 | 🔎 需人工复核 |




## 风险等级分布

| 等级 | 数量 |
|------|------|
| Critical | 0 |
| High | 0 |
| Medium | 0 |
| Low/Info | 0 |


## 攻击路径摘要

在对目标站点 `ai-data-competitions.cn` 的渗透测试中，首先通过目录枚举发现 `/api/competitions` 端点直接返回完整 JSON 格式的比赛数据，包含题目、描述及外部链接，暴露出信息泄露缺陷。进一步探测 `/api/competitions/list` 时，服务器响应 HTTP 500 并回显中文错误 “加载比赛详情失败，请稍后重试”，该异常提示暗示后端数据库查询出错，



## 关键建议


1. 暂无高危发现，继续深入测试


---

> 🦞 持续性渗透测试周期报告 | VulnClaw | 2026-06-07T18:02:24.266307
> **原则**: 未经验证的漏洞 = 误报 = 不写入报告
