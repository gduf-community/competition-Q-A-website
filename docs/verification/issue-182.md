# Web #182 的 API 配套（2026-12-10）

公开首页、C/个人当前页及D增加可选`imageSources:[{maxDimension:320|960|1920,imageUrl}]`。复用现有thumb/medium/large数据库引用；原`imageUrl`兼容保持，历史只有中图时仅一候选。`maxDimension`是编码尺寸上限，不能当作实际像素宽度；竖图、小原图仍按原处理规则。

复现入口见[工程与发布](../modules/工程与发布.md)，使用隔离合成数据库和精确 companion。

实验样本、截图、trace、profile 与运行日志不入库，也不作本地留存；验证只临时生成工件，结束后清理。生产、真实对象存储和真机验收分别记录结论，不以本地样本代替。
