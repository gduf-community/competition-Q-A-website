import { NewCta } from "@/components/marketing/new-cta";
import { NewFeatured } from "@/components/marketing/new-featured";
import { NewFooter } from "@/components/marketing/new-footer";
import { NewHallOfFame } from "@/components/marketing/new-hall-of-fame";
import { NewHero } from "@/components/marketing/new-hero";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { NewStats } from "@/components/marketing/new-stats";
import { HomeClubPreview } from "@/components/marketing/home-club-preview";
import { auth } from "@/lib/auth/auth";
import { reportEvent } from "@/lib/server/observability";
import { clubsData } from "@/lib/data/clubs";
import { getHomepagePortalData } from "@/server/repositories/homepage-repository";

export default async function HomePage() {
  const [session, homepageData] = await Promise.all([
    auth(),
    getHomepagePortalData(),
  ]);

  const registrationOpenCount = homepageData.featuredCompetitions.filter(
    (competition) => competition.status === "registration_open",
  ).length;

  const quickLinks = [
    {
      href: "/competitions",
      label: "报名中赛事",
      value: `${registrationOpenCount} 项`,
      numericValue: registrationOpenCount,
      suffix: "项",
      description: "优先查看当前开放报名和近期将开始的重点赛事。",
    },
    {
      href: "/notifications",
      label: "通知中心",
      value: `${homepageData.latestNotices.length} 条`,
      numericValue: homepageData.latestNotices.length,
      suffix: "条",
      description: "查看已发布公告与比赛阶段通知。",
    },
    {
      href: "/clubs",
      label: "四大社团",
      value: `${clubsData.length} 个`,
      numericValue: clubsData.length,
      suffix: "个",
      description: "查看四大社团的培养方向与赛事支持能力。",
    },
    {
      href: session?.user ? "/me/applications" : "/sign-in",
      label: "我的报名",
      value: session?.user ? "已登录" : "去登录",
      numericValue: undefined,
      suffix: undefined,
      description: session?.user
        ? "查看提交记录、审核进度与后续补充要求。"
        : "登录后可查看个人报名记录与审核状态。",
    },
  ];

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
        <NewStats items={quickLinks} />
        <NewFeatured
          competitions={homepageData.featuredCompetitions.slice(0, 3)}
        />
        <HomeClubPreview clubs={clubsData} />
        <NewHallOfFame entries={homepageData.hallOfFameEntries} />
        <NewCta isLoggedIn={Boolean(session?.user)} />
      </main>
      <NewFooter />
    </div>
  );
}
