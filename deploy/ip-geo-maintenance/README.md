# 独立每周 IP Geo 维护与补全任务

新增补全模式待审；默认继续暂停。不新增依赖、不修改package命令、API启动或迁移脚本。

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
| IP_GEO_JOB_MODE | `maintain`（默认）或明确选择 `enrich` |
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
- 维护模式调用 `pnpm ip-geo:maintain`，补全模式调用 `pnpm ip-geo:enrich`；本进程不并发，下一次排期在当前子进程结束后计算。
- 子进程只接受PATH、时区、CA路径、明确的Geo数据库/保留期参数与CIDR白名单环境；不继承API认证、存储、通用DATABASE_URL或NODE_OPTIONS。维护模式强制关闭腾讯两个开关，不传递TENCENT_MAP_KEY，即使平台误注入也不会调用腾讯。仅已启用的enrich模式传递Key和两个已确认的开关；暂停时不传递Key。
- 输出带UTC时间的scheduled/started/finished/timeout/spawn_failed事件；finished包含success、exit code和signal。CLI继续输出现有无原始IP/凭据的聚合摘要。失败不立即重试，等待下周，需平台日志告警及漏跑监控。
- 单次最长10分钟；超时杀死整个CLI进程组。SIGTERM/SIGINT先停止调度、向子进程组转发SIGTERM，5秒后仍未退出则SIGKILL。仅适用于镜像中的Linux环境。

**维护会物理删除过保留期映射及预算记录，不是dry-run。** 两次DELETE不是一个整体事务，超时/停止不代表没有写入。周调度可能延迟约一周删除。暂停需关闭 `IP_GEO_MAINTENANCE_SCHEDULE_ENABLED` 并重启/停止服务；仅关闭腾讯开关不能阻止维护删除。

## 补全模式启用条件

沿用 `IP_GEO_MAINTENANCE_SCHEDULE_ENABLED` 作为两个模式共用的调度总开关，默认false，以保持现有部署兼容。仅填Key不会启用补全。

完成许可、结果存储条款、隐私告知、Key验证及以下删除授权后，才可由平台配置 `IP_GEO_JOB_MODE=enrich`、总开关true、`IP_GEO_WORKER_ENABLED=true`、`IP_GEO_TENCENT_TERMS_CONFIRMED=true`，并通过平台私密配置提供Key和完整数据库会话连接。已启用enrich缺少任一条件将启动失败，不降级为维护。不得在仓库、日志或PR中记录Key。需数据库现有SELECT/INSERT/UPDATE/DELETE权限；这里不修改授权。

**现有enrich同样先执行物理清理，没有独立关闭清理的参数。** 必须确认实际 `IP_GEO_RETENTION_DAYS`（默认90）：删除 `ip_geo_mapping` 中last_seen_at早于当前时间减保留天数且无有效租约的记录；删除 `ip_geo_daily_budget` 中day早于北京时间当天日期减保留天数的记录。两个DELETE不是一个整体事务。本修复不改变清理策略，也不执行任务。将预算设为0不能关闭清理。

## 验证与上线边界

调度器测试使用合成配置、假子进程和假时钟覆盖两模式命令、开关门控、环境隔离、默认暂停、UTC边界和防重入；真实Node子进程仅验证暂停/等待及SIGTERM退出。不会执行真实CLI、连接数据库或调用定位。此测试不等价于远端CI、完整镜像或生产补全验收。

合并后需重新构建任务镜像并先以暂停状态验证；明确批准补全与清理后才启用。API始终保持 `pnpm start`，无需重放迁移。保留单副本、每周执行告警及漏跑监控。

返回[工程与发布](../../docs/modules/工程与发布.md)、[环境差异](../../docs/开发环境与生产环境差异.md)。

## API冒烟路径

现有 `GET /api/health` 在proxy鉴权前放行，返回200及 `{"status":"ok"}`，不访问数据库。`GET /api/health?ready=1` 仅执行SELECT 1，成功200/ready，故障503/unavailable；均无业务写入。使用API进程实际监听地址，不需要服务Token。此项仅说明源码契约，线上结果由平台核验。
