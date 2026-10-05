import { NewHero } from "@/components/marketing/new-hero";
import { NewFeatured } from "@/components/marketing/new-featured";
import { HonorShowcase } from "@/components/marketing/honor-showcase";
import { NewCta } from "@/components/marketing/new-cta";
import type { HomepagePortalData } from "@/lib/contracts/portal";
import { businessOrigin, readPublic } from "../lib/public-api";
export const dynamic = "force-dynamic";
export default async function Home() {
  const result = await readPublic<HomepagePortalData>("home");
  if ("error" in result) return <main className="mx-auto min-h-[60vh] max-w-5xl px-6 pt-32"><h1 className="text-2xl">公开内容暂时不可用</h1><p>请稍后重试，或前往业务站查看通知。</p></main>;
  const home = result.data;
  return <main><NewHero featuredCompetitions={home.featuredCompetitions} currentUser={null} businessOrigin={businessOrigin()} />
    <NewFeatured competitions={home.featuredCompetitions.slice(0, 3)} /><HonorShowcase awards={home.awardShowcaseEntries} hallOfFameEntries={home.hallOfFameEntries} />
    <NewCta businessOrigin={businessOrigin()} /></main>;
}
