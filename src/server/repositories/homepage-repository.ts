import type { HomepagePortalData } from "@/lib/contracts/portal";
export type { HomepageFaqRecord, HomepagePortalData } from "@/lib/contracts/portal";
import { isDemoDataEnabled } from "@/lib/db/config";
import { listVisibleAwards } from "./award-showcase-repository";
import { listPublicCompetitionSummaries } from "./competition-repository";
import { listActive } from "./hall-of-fame-repository";

export async function getHomepagePortalData(): Promise<HomepagePortalData> {
  const [featuredCompetitions, hallOfFameEntries, awardShowcaseEntries] = await Promise.all([
    listPublicCompetitionSummaries({ sort: "featured", limit: 6 }),
    isDemoDataEnabled()
      ? import("@/lib/mock-data").then(data => data.hallOfFameEntries.filter(row => row.status === "active"))
      : listActive(),
    listVisibleAwards(20),
  ]);
  return { featuredCompetitions, hallOfFameEntries, awardShowcaseEntries };
}
