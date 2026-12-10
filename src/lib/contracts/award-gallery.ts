import type { AwardImageSource } from "./profiles";

/** Public, read-only contracts shared with the Web consumer. No identity or review fields. */
export interface AwardCompetitionSummary {
  competitionId: string;
  competitionTitle: string;
  certificateCount: number;
}
export interface AwardLevelSummary { level: string; certificateCount: number }
export interface AwardYearSummary {
  year: number;
  competitionCount: number;
  certificateCount: number;
  competitions: AwardCompetitionSummary[];
}
export interface AwardYearSummaries {
  totals: { yearCount: number; competitionCount: number; certificateCount: number };
  years: AwardYearSummary[];
}
export interface AwardYearCompetitions extends Omit<AwardYearSummary, "competitions"> {
  competitions: (AwardCompetitionSummary & { levels: AwardLevelSummary[] })[];
}
export interface PublicGalleryCertificate {
  id: string;
  userName: string;
  memberNames: string[];
  competitionTitle: string;
  awardLevel: string | null;
  level: string;
  imageUrl: string;
  imageSources?: AwardImageSource[];
}
export interface AwardCompetitionCertificates extends AwardCompetitionSummary {
  year: number;
  levels: AwardLevelSummary[];
  awards: PublicGalleryCertificate[];
  page: { limit: number; nextCursor: string | null; previousCursor: string | null; pageNumber: number | null; pageCount: number | null };
}

/** Public per-user award gallery used by the hall-of-fame profile page. */
export interface AwardUserCertificates {
  userId: string;
  userName: string;
  certificateCount: number;
  filteredCertificateCount: number;
  levels: AwardLevelSummary[];
  awards: PublicGalleryCertificate[];
  page: { limit: number; pageNumber: number; pageCount: number };
}

export function parseAwardYear(value: string): number | null {
  return /^[1-9]\d{3}$/.test(value) ? Number(value) : null;
}
export function parseAwardCompetitionId(value: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}
export const AWARD_GRADE_WORDS = ["特等", "一等", "二等", "三等", "优秀", "参与"];
/** Structured award scopes, broadest first. `AWARD_SCOPE_WORDS` is the legacy text fallback. */
export const AWARD_SCOPE_RANKS = [
  ["世界级", 0],
  ["亚洲级", 1],
  ["国家级", 2],
  ["省级", 3],
  ["市级", 4],
  ["校级", 5],
  ["院级", 6],
] as const;
export const AWARD_SCOPE_WORDS = AWARD_SCOPE_RANKS.map(([word]) => word);
export const OTHER_AWARD_RANK = 10;
/** Keep aligned with the Web filter limit; include/exclude representations share it. */
export const MAX_AWARD_LEVEL_FILTERS = 100;

/**
 * Rank a structured `award_scope`. Historical combined labels are the fallback
 * when the structured column is absent or empty.
 */
export function awardScopeRank(scope: string | null | undefined, levelFallback = ""): number {
  const value = (scope ?? "").trim();
  const match = AWARD_SCOPE_RANKS.find(([word]) => value === word);
  if (match) return match[1];
  if (!value) return awardLevelRanks(levelFallback)[1];
  return OTHER_AWARD_RANK;
}

/** Repeated `levels` values select a subset of normalized level labels. Empty input means no filter. */
export function parseAwardLevelFilters(values: string[]): string[] | null {
  if (values.length > MAX_AWARD_LEVEL_FILTERS) return null;
  const levels = new Set<string>();
  for (const value of values) {
    const level = value.trim();
    if (!level || [...level].length > 120 || level.includes("\0")) return null;
    levels.add(level);
  }
  return [...levels];
}

export function awardLevelRanks(level: string) {
  return [AWARD_GRADE_WORDS, AWARD_SCOPE_WORDS].map(words => {
    const rank = words.findIndex(word => level.includes(word));
    return rank < 0 ? OTHER_AWARD_RANK : rank;
  });
}

export function compareAwardLevels(left: { level: string }, right: { level: string }) {
  const [leftGrade, leftScope] = awardLevelRanks(left.level);
  const [rightGrade, rightScope] = awardLevelRanks(right.level);
  return leftGrade - rightGrade || leftScope - rightScope
    || Buffer.compare(Buffer.from(left.level), Buffer.from(right.level));
}
