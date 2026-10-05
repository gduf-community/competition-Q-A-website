import type { HomepagePortalData } from "@/lib/contracts/portal";
export type { HomepageFaqRecord, HomepagePortalData } from "@/lib/contracts/portal";
import { listVisibleAwards } from "./award-showcase-repository";
import { listPublicCompetitionSummaries } from "./competition-repository";
import { getHallOfFameEntries } from "./profile-repository";

export async function getHomepagePortalData(): Promise<HomepagePortalData> {
  const [featuredCompetitions, hallOfFameEntries, awardShowcaseEntries] = await Promise.all([
    listPublicCompetitionSummaries({ sort: "featured", limit: 6 }),
    getHallOfFameEntries(),
    listVisibleAwards(20, true),
  ]);
  return { featuredCompetitions, hallOfFameEntries, awardShowcaseEntries };
}
