# 独立每周 IP Geo 维护任务

待审配置，基于 production `d87c737ac3ab7ec88654b31ab4fae1d4bf3f3909`。尚未部署或启用。不新增依赖、不修改package命令、API启动或迁移脚本。

## 镜像与平台配置

从仓库根目录构建：

```sh
docker build -f deploy/ip-geo-maintenance/Dockerfile -t ip-geo-maintenance:review .
```

镜像使用Node22.23.3、pnpm10.34.5及 `pnpm install --frozen-lockfile --prod=false`，保留运行CLI所需的devDependency `tsx`。显式复制源码、tsconfig、CLI及GeoLite2数据，不使用API standalone。Dockerfile专用ignore仅允许这些构建输入，不复制.env或Git目录。构建成功后固定产物digest再部署。

| 配置 | 值 |
| --- | --- |
| 服务 | 独立私网常驻服务，同机仅1实例/副本，更新避免新旧并行 |
| Dockerfile | deploy/ip-geo-maintenance/Dockerfile |
| 启动 | 镜像CMD：`node deploy/ip-geo-maintenance/scheduler.mjs` |
| 公开端口/域名 | 不配置 |
| IP_GEO_MAINTENANCE_SCHEDULE_ENABLED | `false`，必须保持暂停直到具体批准删除 |
| IP_GEO_WORKER_ENABLED | `false` |
| IP_GEO_TENCENT_TERMS_CONFIRMED | `false` |
| TENCENT_MAP_KEY | 不配置 |
| IP_GEO_DATABASE_URL | 仅由平台引用获准的既有私网连接；暂停时不需要；不写入本文件 |
| PG_SSL | 匹配已验证TLS拓扑；true时要求可信证书 |
| IP_GEO_RETENTION_DAYS | 默认90，启用前明确批准实际保留期 |
| SECURITY_GEO_CIDR_MAP/GeoLite2 | 与API保持相同批准配置/数据；不新增定位调用 |

数据库须直连或session pooling，禁止transaction pooling。维护需要两表SELECT/DELETE权限；这里不创建凭据或执行GRANT。数据库会话锁继续提供跨进程互斥，但不能替代平台单副本设置：两个副本在不同启动时刻仍可能先后执行。

## 调度和退出语义

Node内置Date/timer计算下一次UTC周日19:00，即北京时间周一03:00，等价cron `0 19 * * 0`。与机器本地时区无关，不引入cron包。

- 默认暂停：进程保持运行，每小时输出paused；不导入数据库代码、不启动CLI、不连接数据库。
- 获准启用并重启后：等待下一次排期，启动时不补跑、不立即执行。错过排期需另行批准补跑。
- 每次仅调用 `pnpm ip-geo:maintain`；本进程不并发，下一次排期在当前子进程结束后计算。
- 子进程只接受PATH、时区、CA路径、明确的Geo数据库/保留期参数与CIDR白名单环境；不继承API认证、存储、通用DATABASE_URL或NODE_OPTIONS。强制关闭腾讯两个开关，不传递TENCENT_MAP_KEY，即使平台误注入也不会调用腾讯。
- 输出带UTC时间的scheduled/started/finished/timeout/spawn_failed事件；finished包含success、exit code和signal。CLI继续输出现有无原始IP/凭据的聚合摘要。失败不立即重试，等待下周，需平台日志告警及漏跑监控。
- 单次最长10分钟；超时杀死整个CLI进程组。SIGTERM/SIGINT先停止调度、向子进程组转发SIGTERM，5秒后仍未退出则SIGKILL。仅适用于镜像中的Linux环境。

**维护会物理删除过保留期映射及预算记录，不是dry-run。** 两次DELETE不是一个整体事务，超时/停止不代表没有写入。周调度可能延迟约一周删除。暂停需关闭 `IP_GEO_MAINTENANCE_SCHEDULE_ENABLED` 并重启/停止服务；仅关闭腾讯开关不能阻止维护删除。

## 证据与剩余阻塞

本轮在Node22.23.3、只读文件系统、network=none容器执行 `node --test tests/ci/ip-geo-scheduler.test.mjs`：4项全部通过（5个UTC边界、凭据过滤、暂停启动、启用但不补跑及SIGTERM退出）。文档与diff检查通过。测试不调用真实CLI、不连接数据库，不宣称完整任务镜像已验收。完整镜像上次构建在 `npm install --global pnpm@10.34.5` 因 `EAI_AGAIN registry.npmjs.org` 失败，默认及host构建网络均失败，未产生完整镜像；本轮不再次尝试构建。

平台应先在可访问npm的构建环境完成冻结安装，核验CLI/tsx/pg和数据文件可用，再以暂停状态部署。生产删除启用、真实周调度与告警另行验收。API始终保持 `pnpm start`。

返回[工程与发布](../../docs/modules/工程与发布.md)、[环境差异](../../docs/开发环境与生产环境差异.md)。

## API冒烟路径

现有 `GET /api/health` 在proxy鉴权前放行，返回200及 `{"status":"ok"}`，不访问数据库。`GET /api/health?ready=1` 仅执行SELECT 1，成功200/ready，故障503/unavailable；均无业务写入。使用API进程实际监听地址，不需要服务Token。此项仅说明源码契约，线上结果由平台核验。
