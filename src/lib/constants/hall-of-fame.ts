/**
 * 名人堂三级展示、成员身份与进阶方向的集中配置。
 *
 * 该文件是 API 侧 C0 合同的唯一配置来源；Web 侧对应
 * `ai-data-competitions-ui/src/lib/hall-of-fame.ts`，两仓必须保持同值。
 *
 * 约束：
 * - 等级名称、显示顺序、允许进阶方向只从这里读取；
 * - 数字大小不代表进阶方向，禁止用 `level + 1` 或比较大小推断；
 * - 正式称号与进阶政策尚未确认，`policyConfirmed` 固定为 false；
 * - 未确认前使用中性的「一级/二级/三级」占位，不发明荣誉称号。
 */

export const HALL_OF_FAME_LEVEL_ORDER = [1, 2, 3] as const;

export type HallOfFameLevel = (typeof HALL_OF_FAME_LEVEL_ORDER)[number];

export interface HallOfFameLevelMeta {
  level: HallOfFameLevel;
  name: string;
  shortName: string;
  description: string;
  allowedPromotionTargets: readonly HallOfFameLevel[];
  /** 正式称号与进阶方向由维护者最终确认；未确认前使用中性等级占位。 */
  policyConfirmed: false;
}

export const HALL_OF_FAME_LEVEL_CONFIG: Record<
  HallOfFameLevel,
  HallOfFameLevelMeta
> = {
  1: {
    level: 1,
    name: "一级成员",
    shortName: "一级",
    description:
      "在学院竞赛训练与各类赛事中表现突出、经正式核验入选的名人堂成员（中性等级占位名称）。",
    allowedPromotionTargets: [2, 3],
    policyConfirmed: false,
  },
  2: {
    level: 2,
    name: "二级成员",
    shortName: "二级",
    description:
      "持续在高水平赛事中取得优异成绩并承担骨干引领作用的名人堂成员（中性等级占位名称）。",
    allowedPromotionTargets: [3],
    policyConfirmed: false,
  },
  3: {
    level: 3,
    name: "三级成员",
    shortName: "三级",
    description:
      "在学院竞赛历程中具有代表性与深远影响的高阶名人堂成员（中性等级占位名称）。",
    allowedPromotionTargets: [],
    policyConfirmed: false,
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
