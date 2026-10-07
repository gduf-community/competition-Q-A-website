# API CI 与 Zeabur 发布

固定 Node.js 22.23.3、pnpm 10.34.5，唯一锁文件冻结安装。[workflow](../.github/workflows/ci.yml) 保持维护者手动 workflow_dispatch 门禁；默认 deploy=false。本次不改变发布权限或自动部署策略。

## 检查与产物

`pnpm run ci` 依次运行 lint（API invariant、模块边界）、typecheck、权限/单元/CI 规则测试与一次 API build。模块计划与矩阵继续检查全部 10 个后端模块；已删除的 UI 路径和前端测试不再登记。

PostgreSQL job 使用合成 loopback *_test 数据库验证完整迁移/重放、事务、身份、权限、对象边界；构建 API 与冻结 companion Web 后运行真实 HTTP 回归。API 单独运行可不提供 TEST_WEB_DIRECTORY，Web 专项跳过必须单列。测试不读取生产连接或密钥。

构建产物只有 API standalone 与 runtime manifest；打包/解包探针及环境文件、外部依赖链接检查保留。API 仓库不再产生旧全栈网站产物。Web 独立检查与打包，不持有后端凭据。

## 晋级、启动与回滚

维护者手动选择 main 并设置 deploy=true，要求本次全部门禁通过、candidate 仍为当前 main、artifact 仓库/run/SHA/名称/有效期/digest 匹配，并非强制快进既有 production。高权限 job 不 checkout、不执行仓库代码或下载执行产物；只调用固定 GitHub API。详细规则见[公共边界](./公开门户运行边界.md#104-ci与独立发布)。

平台 source、实际消费产物与部署 SHA 必须另核对。发布窗口先按[迁移手册](./生产数据库迁移与回滚手册.md)备份并由单一 runner 显式执行 pnpm db:migrate，再启动 API；pnpm start/start:api 均不迁移。Web 启动也不迁移。

Web/API 分别经本仓 revert PR、检查、新产物和手动晋级回滚；应用回退不等于 Schema 回退。cleanup 基线、已有 deployment 回执和未取得的 digest/入口/演练证据见[运行拆分](./Web与API运行拆分.md)。本次未部署、未触发远程 CI 或生产写入。

原私有到公开 Mock UI 的反向同步 workflow 与脚本已移除；双仓各自维护源码，通过 HTTP 契约和冻结 companion SHA 联调，见[协作说明](./开源仓库同步说明.md)。历史平台与 CI 验证记录保留在[快照](./archive/records/CI与Zeabur发布-物理拆分前.md)。
