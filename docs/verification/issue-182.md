# Web #182 的 API 配套（2026-12-10）

公开首页、C/个人当前页及D增加可选`imageSources:[{maxDimension:320|960|1920,imageUrl}]`。复用现有thumb/medium/large数据库引用；原`imageUrl`兼容保持，历史只有中图时仅一候选。`maxDimension`是编码尺寸上限，不能当作实际像素宽度；竖图、小原图仍按原处理规则。

每个嵌套`imageUrl`由未修改的`resolvePublicAssetUrls`递归走现行批量资格与逐key版本，末次公开资格过滤保持。只解析当前页最多24条、首页最多20条或单条详情，不预解析其他页。A/B仍无图片字段，C look-ahead仍25行，无新编码/表/迁移/公开政策。

当前代码`f51d43a3074956a2a7530f7f893ba8bccca1cbf2`，配对Web实现`418f7ad15a87702ccdde6d3f53519fcc27caa0e2`/build`Vg8Vgx0WjjEOanL4sNpWl`。DB15/15通过；46份实际EXPLAIN仍包括0/10/50/200/1000集中/分散负载。公开素材HTTP扩展覆盖C/D候选相同、全部源正文可读、版本变更及撤回拒绝；完整配对HTTP与Linux CI结果在PR链接，不把源码检查当作OSS验收。

共享profile/repository依赖影响43个入口闭包，逐一检查当前source digest并刷新原有review说明/该HTTP负向证据绑定。保留原baseline、handlers/controls、regressionMatrix、既有负向和例外；门禁不增加豁免，不代替独立审批。

Web有前后各40份真实配对浏览器样本：C DPR3从小thumb转清晰大图、字节增加；D DPR2从large转medium，单张正文7,588→2,654B。完整ResourceTiming/currentSrc/像素/回退/限制由[Web验证记录](https://github.com/gduf-community/ai-data-competitions-ui/blob/codex/issue-182-awards-responsive-images/docs/verification/issue-182.md)维护，不能据此推导SQL/OSS/生产容量收益。SQL原始本地工件`.audit/issue46/api182-plans.json`与HTTP日志可由现有测试重生成；浏览器原始样本在Web PR。

回滚仅移除可选候选字段，旧消费者继续使用原imageUrl。没有新增存储对象、历史回填、资源限额修改或部署。真实OSS及生产cgroup/PSI按用户确认留待验收。

完整HTTP首次87/88：新图片fixture的显式2030年在正常套件结束后残留，使后续分层计数多一赛事；不是放宽计数断言。现按测试自有ID在after清理奖状/赛事，浏览器模式仍保留至独立数据库销毁；完整重跑结果在PR记录。

修复fixture隔离后，当前完整配对HTTP **88/88通过**，无跳过（128,434ms）；此前87/88日志保留，不调整年度计数断言。

首个Linux CI的quality/profiles失败：旧VM单元测试对showcase仓储的替身没有新buildAwardImageSources导出。现让替身复用真实纯函数，保留分页/查询断言；不是新增另一套候选实现。安全、构建等初次已通过，修复后重新验证完整精确head。
