import { NewCta } from "@/components/marketing/new-cta";
import { NewFeatured } from "@/components/marketing/new-featured";
import { NewFooter } from "@/components/marketing/new-footer";
import { HonorShowcase } from "@/components/marketing/honor-showcase";
import { NewHero } from "@/components/marketing/new-hero";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { auth } from "@/lib/auth/auth";
import { reportEvent } from "@/lib/server/observability";
import { getHomepagePortalData } from "@/server/repositories/homepage-repository";

export default async function HomePage() {
  const [session, homepageData] = await Promise.all([
    auth(),
    getHomepagePortalData(),
  ]);

  const currentUser = session?.user
    ? {
        name: session.user.name ?? "未命名用户",
        role: session.user.role,
      }
    : null;

  await reportEvent({
    userId: session?.user?.id,
    eventType: "view_home",
    targetType: "portal",
    sourcePage: "/",
    metadata: {
      featuredCompetitionCount: homepageData.featuredCompetitions.length,
      latestNoticeCount: homepageData.latestNotices.length,
    },
  });

  return (
    <div className="relative min-h-screen bg-background">
      <NewNavbar currentUser={currentUser} />
      <main>
        <NewHero
          featuredCompetitions={homepageData.featuredCompetitions}
          currentUser={currentUser}
        />
        <NewFeatured
          competitions={homepageData.featuredCompetitions.slice(0, 3)}
        />
        <HonorShowcase
          awards={homepageData.awardShowcaseEntries}
          hallOfFameEntries={homepageData.hallOfFameEntries}
        />
        <NewCta isLoggedIn={Boolean(session?.user)} />
      </main>
      <NewFooter />
    </div>
  );
}
