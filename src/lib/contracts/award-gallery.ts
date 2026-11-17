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
}
export interface AwardCompetitionCertificates extends AwardCompetitionSummary {
  year: number;
  levels: AwardLevelSummary[];
  awards: PublicGalleryCertificate[];
  page: { limit: number; nextCursor: string | null; previousCursor: string | null; pageNumber: number | null; pageCount: number | null };
}

export function parseAwardYear(value: string): number | null {
  return /^[1-9]\d{3}$/.test(value) ? Number(value) : null;
}
export function parseAwardCompetitionId(value: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}
export const AWARD_GRADE_WORDS = ["特等", "一等", "二等", "三等", "优秀", "参与"];
export const AWARD_SCOPE_WORDS = ["国家级", "省级", "市级", "校级", "院级"];
export const OTHER_AWARD_RANK = 10;
export const MAX_AWARD_LEVEL_FILTERS = 30;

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
