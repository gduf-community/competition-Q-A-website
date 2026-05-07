import { NewCta } from "@/components/marketing/new-cta";
import { NewFeatured } from "@/components/marketing/new-featured";
import { NewFooter } from "@/components/marketing/new-footer";
import { NewHallOfFame } from "@/components/marketing/new-hall-of-fame";
import { NewHero } from "@/components/marketing/new-hero";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { NewNoticeBoard } from "@/components/marketing/new-notice-board";
import { NewStats } from "@/components/marketing/new-stats";
import { LayoutLines } from "@/components/ui/layout-lines";
import { auth } from "@/lib/auth/auth";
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
      description: "优先查看当前开放报名和近期将开始的重点比赛。",
    },
    {
      href: "/#latest-notices",
      label: "最新通知",
      value: `${homepageData.latestNotices.length} 条`,
      numericValue: homepageData.latestNotices.length,
      suffix: "条",
      description: "已发布公告统一回到比赛详情页查看完整安排。",
    },
    {
      href: "/#hall-of-fame",
      label: "名人堂",
      value: `${homepageData.hallOfFameEntries.length} 位`,
      numericValue: homepageData.hallOfFameEntries.length,
      suffix: "位",
      description: "展示活跃竞赛人物和获奖经验分享。",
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

  return (
    <div className="relative min-h-screen bg-background">
      <LayoutLines />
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
        <NewNoticeBoard notices={homepageData.latestNotices} />
        <NewHallOfFame entries={homepageData.hallOfFameEntries} />
        <NewCta />
      </main>
      <NewFooter />
    </div>
  );
}
