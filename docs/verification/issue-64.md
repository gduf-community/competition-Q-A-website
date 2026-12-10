# Web #64 API配套与本轮验收（2026-12-10）

`getVisibleAwardById`先验证UUID形状，非法/缺失或非公开记录仍null/HTTP404；真实DB/非兼容成员错误不再被catch-all吞成不存在，而交由原Guard返回private/no-store的500。保留当前approved/user/image政策和成员表缺失兼容，没有新增比赛join或资格政策。

复现入口见[工程与发布](../modules/工程与发布.md)，使用隔离合成数据库和精确 companion。

实验样本、截图、trace、profile 与运行日志不入库，也不作本地留存；验证只临时生成工件，结束后清理。生产、真实对象存储和真机验收分别记录结论，不以本地样本代替。
