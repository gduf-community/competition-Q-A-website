# API CI 与 ECS 发布边界

2026-10-21 现网已迁至ECS，精确版本、资源事故和更新边界见[部署记录](阿里云迁移部署.md)；源码整合不等于生产发布。

2026-10-07：API 检查保持现状，仅移除 CD；Web CI 默认对所有分支 push 和 PR 自动运行。两仓没有 deploy 输入、promote job、写权限或 production 分支晋级。

## API 检查与产物

[workflow](../.github/workflows/ci.yml)仍只接受手动 `workflow_dispatch`，保留 `base_sha`：填写完整 40 位 SHA 做模块影响分析，留空检查全部模块。plan、modules、quality、build、database、required 的步骤、测试和汇总门禁不变；任何必需检查失败、取消或跳过时 `CI required` 失败。

固定 Node.js 22.23.3、pnpm 10.34.5，冻结唯一锁文件。`pnpm run ci` 执行 lint/API 边界、typecheck、权限/单元/CI 规则回归与 API build；模块矩阵检查登记的后端源码与专项测试。

PostgreSQL job 使用本次随机创建的 loopback 合成测试库，验证迁移、事务、身份、权限与对象边界；构建 API 和工作流内固定 companion Web SHA 后执行双进程 HTTP 回归。单独 API 的 Web 专项跳过须单列，不以单测替代 DB/HTTP 证据。CI 不读取生产密钥或连接。

2026-10-27：默认 companion 更新为已包含官方获奖名单及受控下载 BFF 的 Web `fa8b948516fed1a6c43169af5ec0055d4503d4ee`，替换尚无这些路由的旧 `0b0d5949`，不以跳过下载检查处理 404。上传 transport 固定源码指纹仅将 CRLF 规范为 LF 后校验，覆盖 Windows 与 Linux checkout，仍拒绝其他源码字节变化。两项均为开发/CI 修复，不改变生产 Web/API 版本或授权规则。

API standalone 打包保留环境文件/外部链接拒绝与解包探针。runtime manifest 记录 unit、仓库、精确 SHA、companion SHA、平台/架构、锁文件与 payload SHA256；只上传 runtime.tar.gz 和 manifest，保留 14 天。产物用于核验，上传不会部署。

## 手动检查

```bash
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref <branch>
gh workflow run ci.yml --repo gduf-community/competition-Q-A-website --ref <branch> -f base_sha=<full-40-char-sha>
```

此处命令中的分支与 SHA 需替换为实际对象；Windows 可用 `gh.exe`。工作流不再接受 deploy 参数，推送/PR/合并队列不会自动触发 API CI。Web 的独立自动检查见 [Web CI 文档](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/CI与构建.md)。

## 停止 CD 与生产边界

GitHub Actions 不修改 production ref、调用部署平台或执行生产迁移。现网已迁至ECS；旧production ref与Zeabur平台订阅属于独立边界，不能从工作流无deploy推断平台订阅已关闭。[API #95](https://github.com/gduf-community/competition-Q-A-website/issues/95)承接原 Web #106 的平台操作与证据。

若另行批准发布，由维护者核对精确源码/产物、备份、运行环境与入口，按[迁移手册](./生产数据库迁移与回滚手册.md)核对目标schema，仅由单一 runner 显式执行本次已审查的新增SQL，禁止对恢复库直接重放全目录；随后验证并启动冒烟。`pnpm start` 不迁移；Web 启动与回退均不写 API Schema/存储。代码回退可经目标仓库 revert PR 和检查，平台实际回部署与数据库恢复是独立操作。

旧手动晋级设计只作为[历史快照](./archive/records/CI与Zeabur发布-物理拆分前.md)。物理拆分的旧部署回执、未取得的 provider digest/入口/演练材料见[运行拆分](./Web与API运行拆分.md)。源码、本地检查、远程 CI 与生产证据分别记录。

返回[文档入口](./README.md) · [工程模块](./modules/工程与发布.md)。
