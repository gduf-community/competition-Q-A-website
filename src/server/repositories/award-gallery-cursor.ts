import { parseAwardCompetitionId } from "@/lib/contracts/award-gallery";

export const DEFAULT_AWARD_PAGE_SIZE = 24;
export const MAX_AWARD_PAGE_SIZE = 24;
/** Numbered navigation is an explicit offset mode; cursors remain the stable link mode. */
export const MAX_AWARD_PAGE_NUMBER = 10000;
export class InvalidAwardPageError extends Error {
  constructor() { super("无效的证书分页参数。"); }
}
export interface AwardCursor {
  /** v2 predates structured award scope and falls back to the level label. */
  version: 2 | 3;
  year: number;
  competitionId: string;
  direction: "after" | "before";
  level: string;
  /** Structured award scope for v3; absent on legacy v2 cursors. */
  scope?: string | null;
  displayOrder: number;
  createdAt: string;
  id: string;
}
export function encodeAwardCursor(cursor: AwardCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}
export function parseAwardPage(input: { year: number; competitionId: string; limit?: string; cursor?: string; page?: string }) {
  const limit = input.limit === undefined ? DEFAULT_AWARD_PAGE_SIZE : Number(input.limit);
  if ((input.limit !== undefined && !/^[1-9]\d?$/.test(input.limit)) || !Number.isInteger(limit) || limit > MAX_AWARD_PAGE_SIZE || limit < 1) throw new InvalidAwardPageError();
  if (input.cursor !== undefined && input.page !== undefined) throw new InvalidAwardPageError();
  const page = input.page === undefined ? null : Number(input.page);
  if (input.page !== undefined && (!/^[1-9]\d{0,4}$/.test(input.page) || !Number.isInteger(page) || page! < 1 || page! > MAX_AWARD_PAGE_NUMBER)) throw new InvalidAwardPageError();
  if (input.cursor === undefined) return { limit, cursor: null, page };
  // Allow a full 120-character database label even when JSON escapes its characters.
  if (!/^[A-Za-z0-9_-]{1,1536}$/.test(input.cursor)) throw new InvalidAwardPageError();
  try {
    const raw: unknown = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
    if (!raw || typeof raw !== "object") throw new InvalidAwardPageError();
    const c = raw as AwardCursor;
    const hasScope = Object.prototype.hasOwnProperty.call(c, "scope");
    if ((c.version !== 2 && c.version !== 3) || (c.version === 3 && !hasScope) ||
      (hasScope && c.scope !== null && (typeof c.scope !== "string" || [...c.scope].length > 120 || c.scope.includes("\0"))) ||
      c.year !== input.year || c.competitionId !== input.competitionId ||
      typeof c.level !== "string" || !c.level || [...c.level].length > 120 || c.level.includes("\0") ||
      !["after", "before"].includes(c.direction) || !Number.isInteger(c.displayOrder) || c.displayOrder < -2147483648 || c.displayOrder > 2147483647 ||
      typeof c.id !== "string" || parseAwardCompetitionId(c.id) !== c.id || typeof c.createdAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(c.createdAt)) throw new InvalidAwardPageError();
    const date = new Date(c.createdAt);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== c.createdAt.slice(0, 19)) throw new InvalidAwardPageError();
    return { limit, cursor: c, page: null };
  } catch { throw new InvalidAwardPageError(); }
}
