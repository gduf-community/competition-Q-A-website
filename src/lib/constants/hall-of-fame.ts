/**
 * 名人堂三级展示、成员身份与进阶方向的集中配置。
 *
 * 该文件是 API 侧 C0 合同的唯一配置来源；Web 侧对应
 * `ai-data-competitions-ui/src/lib/hall-of-fame.ts`，两仓必须保持同值。
 *
 * 约束：
 * - 等级名称、显示顺序、允许进阶方向只从这里读取；
 * - 数字大小不代表进阶方向，禁止用 `level + 1` 或比较大小推断；
 * - 正式称号已由维护者确认：1 级=天骄、2 级=地英、3 级=人杰。
 */

export const HALL_OF_FAME_LEVEL_ORDER = [1, 2, 3] as const;

export type HallOfFameLevel = (typeof HALL_OF_FAME_LEVEL_ORDER)[number];

export interface HallOfFameLevelMeta {
  level: HallOfFameLevel;
  name: string;
  shortName: string;
  description: string;
  allowedPromotionTargets: readonly HallOfFameLevel[];
  /** 正式称号由维护者确认（天骄/地英/人杰）。 */
  policyConfirmed: boolean;
}

export const HALL_OF_FAME_LEVEL_CONFIG: Record<
  HallOfFameLevel,
  HallOfFameLevelMeta
> = {
  1: {
    level: 1,
    name: "天骄",
    shortName: "天骄",
    description:
      "名人堂最高等级，收录经正式核验取得突出竞赛成绩的成员。",
    allowedPromotionTargets: [2, 3],
    policyConfirmed: true,
  },
  2: {
    level: 2,
    name: "地英",
    shortName: "地英",
    description:
      "名人堂第二等级，收录经正式核验取得优秀竞赛成绩的成员。",
    allowedPromotionTargets: [1, 3],
    policyConfirmed: true,
  },
  3: {
    level: 3,
    name: "人杰",
    shortName: "人杰",
    description:
      "名人堂第三等级，收录经正式核验入选的竞赛优秀成员。",
    allowedPromotionTargets: [1, 2],
    policyConfirmed: true,
  },
};

export function getHallOfFameLevelMeta(
  level: HallOfFameLevel,
): HallOfFameLevelMeta {
  return HALL_OF_FAME_LEVEL_CONFIG[level];
}

export function getAllowedPromotionTargets(
  fromLevel: HallOfFameLevel | null,
  overrideMap?: Partial<
    Record<HallOfFameLevel, readonly HallOfFameLevel[]>
  >,
): readonly HallOfFameLevel[] {
  if (fromLevel === null) {
    return HALL_OF_FAME_LEVEL_ORDER;
  }
  return (
    overrideMap?.[fromLevel] ??
    HALL_OF_FAME_LEVEL_CONFIG[fromLevel].allowedPromotionTargets
  );
}

/** 仅允许精确段 "1" | "2" | "3"，其余（含 "0"、"4"、"01"、非数字）一律无效。 */
export function parseHallOfFameLevelSegment(
  segment: string,
): HallOfFameLevel | null {
  if (segment === "1") return 1;
  if (segment === "2") return 2;
  if (segment === "3") return 3;
  return null;
}

/** 成绩年份 / 入选或进阶年份的合法范围（与 Web 合同一致）。 */
export const HALL_OF_FAME_YEAR_MIN = 1990;
export const HALL_OF_FAME_YEAR_MAX = 2100;

/** 名人堂专用照片的客户端合同上限；服务端最终限制由 A3 结合既有预算确定。 */
export const HALL_OF_FAME_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const HALL_OF_FAME_PHOTO_ALLOWED_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

/** 上传入口继续复用 `/api/uploads`，只新增 scope，不新建大文件代理。 */
export const HALL_OF_FAME_UPLOAD_SCOPE = "hall_portrait";

/** Web 三级展示渐进开关的环境变量名；默认关闭，API 不根据该开关改变存储。 */
export const HALL_OF_FAME_HIERARCHY_ENABLED_ENV =
  "HALL_OF_FAME_HIERARCHY_ENABLED";

export const HALL_OF_FAME_STATUS_LABELS = {
  invited: "已邀请",
  candidate: "待审核",
  active: "展示中",
  hidden: "已隐藏",
} as const;

export const HALL_OF_FAME_MEMBER_STATUS_LABELS = {
  serving: "现役成员",
  honorary: "荣誉成员",
} as const;

export const HALL_OF_FAME_PHOTO_STATUS_LABELS = {
  unsubmitted: "未提交",
  pending: "待审核",
  published: "已发布",
} as const;

export const HALL_OF_FAME_PHOTO_REQUEST_STATUS_LABELS = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已驳回",
  withdrawn: "已撤回",
} as const;

export const HALL_OF_FAME_MILESTONE_TYPE_LABELS = {
  inducted: "首次入选",
  promoted: "进阶晋级",
} as const;
