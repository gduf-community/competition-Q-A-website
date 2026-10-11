import type { ApplicationQueryFilters } from "@/lib/contracts/applications";
import { isDemoDataEnabled } from "@/lib/db/config";
import { applications as mockApplications } from "@/lib/mock-data";
import { normalizeSearchText, type SearchMode } from "@/lib/search";

export function queryDemoApplications(filters: ApplicationQueryFilters & { mode?: SearchMode } = {}) {
  if (!isDemoDataEnabled()) throw new Error("演示适配器仅允许显式本地 demo 模式。");
  if (filters.allowedCompetitionIds && filters.allowedCompetitionIds.length === 0) {
    return [];
  }

  const keyword = filters.keyword ? normalizeSearchText(filters.keyword, filters.mode) : "";

  return [...mockApplications]
    .filter((item) => {
      if (filters.applicationId && item.id !== filters.applicationId) return false;
      if (filters.status && item.status !== filters.status) return false;
      if (filters.competitionId && item.competitionId !== filters.competitionId) return false;
      if (filters.applicantName && item.applicantName !== filters.applicantName) return false;
      if (filters.applicantUserId) return false;
      if (
        filters.allowedCompetitionIds &&
        filters.allowedCompetitionIds.length > 0 &&
        !filters.allowedCompetitionIds.includes(item.competitionId)
      ) {
        return false;
      }

      if (!keyword) return true;

      return [item.competitionTitle, item.applicantName, item.college].some((value) =>
        filters.mode === "exact" ? normalizeSearchText(value, "exact") === keyword : normalizeSearchText(value).includes(keyword),
      );
    })
    .sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1));
}
