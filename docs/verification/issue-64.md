# Web #64 API配套与本轮验收（2026-12-10）

`getVisibleAwardById`先验证UUID形状，非法/缺失或非公开记录仍null/HTTP404；真实DB/非兼容成员错误不再被catch-all吞成不存在，而交由原Guard返回private/no-store的500。保留当前approved/user/image政策和成员表缺失兼容，没有新增比赛join或资格政策。

代码`fe44015a`、安全证据`8743158962aeb756719594533b0351227777c99b`；Web最终浏览器`042951a75e2eb287b0ec268dc85740ce6c5043ee`/build`iCzlOwW8oYSKv5sE9MZwT`。本地DB16/16、完整HTTP88/88（123,495ms）、lint/types/build、安全继承通过；最终LinuxCI将固定Web最终完整SHA，链接在PR正文。15个实际受影响依赖闭包刷新现有说明/摘要和分层HTTP负向证据，原baseline/controls/例外不变。

真实DB测试通过重命名独立测试库奖状表证明异常传播；完整配对HTTP检查非法/随机ID404及A/B/C/D表故障Guard500。合成浏览器15组+入仓28项验证404/数据错误/图片错误分别反馈、恢复后重试、当前计数/分页和详情分享返回。Web记录[全部原始样本和交付](https://github.com/gduf-community/ai-data-competitions-ui/blob/codex/issue-64-awards-acceptance/docs/verification/issue-64.md)，图片/主线程阶段数据仍绑定各自版本。

1000证书HTTP诊断5波×12并发，60请求、0错误，池上限5、peak active5/waiting8、acquisition errors0。与浏览器功能验收同机重叠，P50约3169ms/P95约4103ms仅描述这一批，不作改动收益或生产分位数结论。0/10/50/200/1000集中/分散SQL与46份原计划复用#48/#182；不是实际OSS/systemd/cgroup/PSI或1/5/10/20浏览会话容量验收。

本轮用户确认交付PR、本地和CI，真实OSS留待验收。未施加/更改生产资源限额、部署、迁移或回填；无OOM不能替代MemoryHigh/PSI。部分前端字节/延迟取舍和移动长任务尚未证明预算达标，详情见Web报告。回滚本修复会恢复旧错误误判，应连同配对Web故障语义核对；其他候选字段可兼容独立撤销，历史存储不变。
