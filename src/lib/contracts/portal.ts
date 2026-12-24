import type { NoticeRecord } from "@/lib/types";
import type { PublicCompetitionSummary } from "./public-portal";
import type { HallOfFameRow, AwardShowcaseRow } from "./profiles";

export type NoticeOperatorKind = "user" | "system" | "unknown";

export interface NoticeLastOperator {
  id: string | null;
  name: string;
  kind: NoticeOperatorKind;
}

export interface AdminNoticeRecord extends NoticeRecord {
  lastOperator: NoticeLastOperator;
}

export interface AdminNoticeSummaryRecord extends Omit<AdminNoticeRecord, "content"> {
  excerpt: string;
}

export function resolveNoticeLastOperator(input: {
  operatorId?: string | null;
  operatorName?: string | null;
  isSystem?: boolean;
}): NoticeLastOperator {
  if (input.isSystem) {
    return { id: null, name: "系统", kind: "system" };
  }
  const id =
    typeof input.operatorId === "string" && input.operatorId.trim()
      ? input.operatorId.trim()
      : null;
  const name = typeof input.operatorName === "string" ? input.operatorName.trim() : "";
  if (id && name) {
    return { id, name, kind: "user" };
  }
  return { id: null, name: "未知", kind: "unknown" };
}

export interface PublishedNoticeRecord {
  id: string;
  competitionId: string | null;
  competitionTitle: string | null;
  title: string;
  content: string;
  priority: NoticeRecord["priority"];
  deliveryScope: NoticeRecord["deliveryScope"];
  allowPopup: boolean;
  publishedAt: string;
  expiresAt: string | null;
  updatedAt: string;
}

export interface HomepageFaqRecord {
  id: string;
  question: string;
  answer: string;
  competitionId: string;
  competitionTitle: string;
}

export interface HomepagePortalData {
  featuredCompetitions: PublicCompetitionSummary[];
  hallOfFameEntries: HallOfFameRow[];
  awardShowcaseEntries: AwardShowcaseRow[];
}
