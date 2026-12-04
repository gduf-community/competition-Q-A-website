# 历史文档归档

[2026-12-04 Agent 文字消融评分](./records/agent-context-ablation-2026-12-04.json)：原基线九次隔离试次、预注册裁剪规则与审计限制；不代表当前 PR 或生产状态的验证。

整理日期：2026-10-04。归档保留原稿，不作为当前功能、需求、权限或发布流程的直接依据。每份材料均可从本页访问，二进制输入可下载/用相应工具查看。

2026-10-04 首次整理包含14份旧方案/记录/关系图，以及6份现行参考重写前的快照。2026-10-16 已按职责把 Web 主导原稿/附件迁入 Web，混合稿按章节拆分；见[完整归属清单](../文档归属与迁移清单.md)。归档不表示方案全部实现；当前行为按[模块目录](../modules/README.md)和[现行参考入口](../README.md)核对。仍在实施的重构/搜索/UI计划留在根目录并标状态。

| 历史主题 | 当前入口 |
| --- | --- |
| 安全、反调试、规则、态势 | [安全中心](../modules/安全中心.md) |
| 看板、SQL、搜索 | [看板](../modules/数据看板.md)、[SQL](../modules/SQL查询台.md)、[搜索](../modules/后台搜索.md) |
| 社团、个人与人物 | [社团](../modules/社团与内容管理.md)、[个人](../modules/个人资料与公开人物.md)、[名人堂](../modules/名人堂.md) |
| 图片和展示 | [上传](../modules/上传与富文本.md)、[前端](../modules/前端底座.md) |
| 旧字段/状态/模型/回归 | [Schema](../数据库表字段映射.md)、[白名单](../数据库表字段映射_查询白名单标注版.md)、[状态](../状态流转矩阵.md)、[报名](../报名表数据模型与导出约束.md)、[回归](../端到端回归执行清单.md) |

## 历史方案

- [plans/homepage-migration-plan](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/homepage-migration-plan.md>)
- [plans/next_discussion_platform模板评估与吸收方案](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/next_discussion_platform模板评估与吸收方案.md>)
- [plans/plan-hall-of-fame](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/plan-hall-of-fame.md>)
- [plans/sql查询台前端设计](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/sql查询台前端设计.md>)
- [plans/waf规则集并入方案](<./plans/waf规则集并入方案.md>)
- [plans/上线差距评估](<./plans/上线差距评估.md>)
- [plans/个人中心与名人堂联动方案](<./plans/个人中心与名人堂联动方案.md>)
- [plans/反调试](<./plans/反调试.md>)
- [plans/图片压缩算法](<./plans/图片压缩算法.md>)
- [plans/图片懒加载](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/图片懒加载.md>)
- [plans/态势感知地图](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/态势感知地图.md>)
- [plans/数据看板搭建](<./plans/数据看板搭建.md>)
- [plans/模糊搜索](<./plans/模糊搜索.md>)
- [plans/看板优化](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/看板优化.md>)
- [plans/补洞](<./plans/补洞.md>)
- [plans/首屏简化方案](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/首屏简化方案.md>)
- [plans/首页视觉升级与四大社团展示页计划](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/首页视觉升级与四大社团展示页计划.md>)
- [plans/首页门面化改版方案](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/plans/首页门面化改版方案.md>)

## 阶段记录与旧参考快照

- [records/代码组织-2026-10-04前](<./records/代码组织-2026-10-04前.md>)
- [records/态势感知](<./records/态势感知.md>)
- [records/报名表数据模型与导出约束-2026-10-04前](<./records/报名表数据模型与导出约束-2026-10-04前.md>)
- [records/数据库表字段映射-2026-10-04前](<./records/数据库表字段映射-2026-10-04前.md>)
- [records/数据库表字段映射_查询白名单标注版-2026-10-04前](<./records/数据库表字段映射_查询白名单标注版-2026-10-04前.md>)
- [records/状态流转矩阵-2026-10-04前](<./records/状态流转矩阵-2026-10-04前.md>)
- [records/社团功能后端实现文档](<./records/社团功能后端实现文档.md>)
- [records/端到端回归执行清单-2026-10-04前](<./records/端到端回归执行清单-2026-10-04前.md>)
- [records/问题修复记录-2026-05-01](<./records/问题修复记录-2026-05-01.md>)
- [records/问题修复记录-2026-06-08](<./records/问题修复记录-2026-06-08.md>)

## 历史审计与安全报告

- [reports/security-report](<./reports/security-report.md>)
- [reports/security-report/penetration-test-report](<./reports/security-report/penetration-test-report.md>)
- [reports/security-report/persistent_cycle001_20260607_180224_https___ai-data-competitions.cn_](<./reports/security-report/persistent_cycle001_20260607_180224_https___ai-data-competitions.cn_.md>)
- [reports/security-report/security-report 第一版](<./reports/security-report/security-report 第一版.md>)
- [reports/security-report/security-report 第七版](<./reports/security-report/security-report 第七版.md>)
- [reports/security-report/security-report 第三版](<./reports/security-report/security-report 第三版.md>)
- [reports/security-report/security-report 第九版](<./reports/security-report/security-report 第九版.md>)
- [reports/security-report/security-report 第二十一版](<./reports/security-report/security-report 第二十一版.md>)
- [reports/security-report/security-report 第二十三版](<./reports/security-report/security-report 第二十三版.md>)
- [reports/security-report/security-report 第二十二版](<./reports/security-report/security-report 第二十二版.md>)
- [reports/security-report/security-report 第二十五版](<./reports/security-report/security-report 第二十五版.md>)
- [reports/security-report/security-report 第二十四版](<./reports/security-report/security-report 第二十四版.md>)
- [reports/security-report/security-report 第二十版](<./reports/security-report/security-report 第二十版.md>)
- [reports/security-report/security-report 第二版](<./reports/security-report/security-report 第二版.md>)
- [reports/security-report/security-report 第五版](<./reports/security-report/security-report 第五版.md>)
- [reports/security-report/security-report 第八版](<./reports/security-report/security-report 第八版.md>)
- [reports/security-report/security-report 第六版](<./reports/security-report/security-report 第六版.md>)
- [reports/security-report/security-report 第十一版](<./reports/security-report/security-report 第十一版.md>)
- [reports/security-report/security-report 第十七版](<./reports/security-report/security-report 第十七版.md>)
- [reports/security-report/security-report 第十三版](<./reports/security-report/security-report 第十三版.md>)
- [reports/security-report/security-report 第十九版](<./reports/security-report/security-report 第十九版.md>)
- [reports/security-report/security-report 第十二版](<./reports/security-report/security-report 第十二版.md>)
- [reports/security-report/security-report 第十五版](<./reports/security-report/security-report 第十五版.md>)
- [reports/security-report/security-report 第十八版](<./reports/security-report/security-report 第十八版.md>)
- [reports/security-report/security-report 第十六版](<./reports/security-report/security-report 第十六版.md>)
- [reports/security-report/security-report 第十四版](<./reports/security-report/security-report 第十四版.md>)
- [reports/security-report/security-report 第十版](<./reports/security-report/security-report 第十版.md>)
- [reports/security-report/security-report 第四版](<./reports/security-report/security-report 第四版.md>)
- [reports/security-report/security-report](<./reports/security-report/security-report.md>)
- [reports/代码审计](<./reports/代码审计.md>)

## 外部输入、关系图与模板参考

- [reference-inputs/skills](<./reference-inputs/skills.md>)
- [reference-inputs/四大社团修改意见/修改(3).docx](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/reference-inputs/四大社团修改意见/修改(3).docx>)
- [reference-inputs/四大社团修改意见/爪哇与ACM修改.docx](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/reference-inputs/四大社团修改意见/爪哇与ACM修改.docx>)
- [reference-inputs/四大社团修改意见/竞赛平台补充(2).docx](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/reference-inputs/四大社团修改意见/竞赛平台补充(2).docx>)
- [reference-inputs/四大社团修改意见/量化投资](<https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/reference-inputs/四大社团修改意见/量化投资.md>)
- [reference-inputs/实体关系总览.canvas](<./reference-inputs/实体关系总览.canvas>)
- [reference-inputs/强前置条件约束](<./reference-inputs/强前置条件约束.md>)
- [reference-inputs/通用项目架构模板](<./reference-inputs/通用项目架构模板.md>)

历史链接修复仅让搬迁后引用可读；文中代码片段/历史行号不保证适用于当前源码。恢复历史目标前应核对当前产品基线，按[维护约定](../文档维护约定.md)建立现行版本。

返回[文档总入口](../README.md)

## Web/API 物理拆分前快照

- [代码组织](./records/代码组织-物理拆分前.md)
- [Web与API运行拆分](./records/Web与API运行拆分-物理拆分前.md)
- [CI与Zeabur发布](./records/CI与Zeabur发布-物理拆分前.md)
- [开源仓库同步说明](./records/开源仓库同步说明-物理拆分前.md)
- [路由与接口索引](./records/路由与接口索引-物理拆分前.md)

## 文档分仓前快照（2026-10-07）

前端规范、模板评估与设计调研正文已迁入 Web；以下链接直达所属仓库。API 旧 Markdown 路径保留兼容导向；跨栈任务历史仍由 API 保存。逐文件归属见[迁移清单](../文档归属与迁移清单.md)。

- [页面结构与用户流程-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/页面结构与用户流程-分仓前.md)
- [组件选型与分层策略-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/组件选型与分层策略-分仓前.md)
- [视觉与交互规范-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/视觉与交互规范-分仓前.md)
- [浏览器兼容策略与测试基线-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/浏览器兼容策略与测试基线-分仓前.md)
- [ui重写-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/ui重写.md)
- [管理台使用手册-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/管理台使用手册-分仓前.md)
- [技术选型与模板映射-分仓前](https://github.com/gduf-community/ai-data-competitions-ui/blob/main/docs/archive/records/技术选型与模板映射-分仓前.md)
- [公开协作与任务拆分-分仓前](./records/%E5%85%AC%E5%BC%80%E5%8D%8F%E4%BD%9C%E4%B8%8E%E4%BB%BB%E5%8A%A1%E6%8B%86%E5%88%86-%E5%88%86%E4%BB%93%E5%89%8D.md)
