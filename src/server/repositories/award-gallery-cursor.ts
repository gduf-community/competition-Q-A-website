import { parseAwardCompetitionId } from "@/lib/contracts/award-gallery";

export const DEFAULT_AWARD_PAGE_SIZE = 24;
export const MAX_AWARD_PAGE_SIZE = 24;
export class InvalidAwardPageError extends Error {
  constructor() { super("无效的证书分页参数。"); }
}
export interface AwardCursor {
  version: 2;
  year: number;
  competitionId: string;
  direction: "after" | "before";
  level: string;
  displayOrder: number;
  createdAt: string;
  id: string;
}
export function encodeAwardCursor(cursor: AwardCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}
export function parseAwardPage(input: { year: number; competitionId: string; limit?: string; cursor?: string }) {
  const limit = input.limit === undefined ? DEFAULT_AWARD_PAGE_SIZE : Number(input.limit);
  if ((input.limit !== undefined && !/^[1-9]\d?$/.test(input.limit)) || !Number.isInteger(limit) || limit > MAX_AWARD_PAGE_SIZE || limit < 1) throw new InvalidAwardPageError();
  if (input.cursor === undefined) return { limit, cursor: null };
  // Allow a full 120-character database label even when JSON escapes its characters.
  if (!/^[A-Za-z0-9_-]{1,1536}$/.test(input.cursor)) throw new InvalidAwardPageError();
  try {
    const raw: unknown = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
    if (!raw || typeof raw !== "object") throw new InvalidAwardPageError();
    const c = raw as AwardCursor;
    if (c.version !== 2 || c.year !== input.year || c.competitionId !== input.competitionId ||
      typeof c.level !== "string" || !c.level || [...c.level].length > 120 || c.level.includes("\0") ||
      !["after", "before"].includes(c.direction) || !Number.isInteger(c.displayOrder) || c.displayOrder < -2147483648 || c.displayOrder > 2147483647 ||
      typeof c.id !== "string" || parseAwardCompetitionId(c.id) !== c.id || typeof c.createdAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(c.createdAt)) throw new InvalidAwardPageError();
    const date = new Date(c.createdAt);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== c.createdAt.slice(0, 19)) throw new InvalidAwardPageError();
    return { limit, cursor: c };
  } catch { throw new InvalidAwardPageError(); }
}
