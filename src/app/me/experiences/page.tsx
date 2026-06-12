import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { ExperiencePostList } from "@/components/profile/experience-post-list";
import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import {
  listMyExperiencePosts,
  type ExperiencePostRow,
} from "@/server/repositories/experience-post-repository";
import { getShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";

export default async function MyExperiencesPage() {
  const sessionUser = await getSessionUser();
  const userId = sessionUser.id!;

  if (!isDatabaseConfigured()) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="个人中心"
          title="经验文章"
          description="撰写并管理竞赛经验分享文章。"
        />
        <EmptyState
          title="数据库未配置"
          description="经验文章功能需要数据库支持，请联系管理员完成配置。"
        />
      </div>
    );
  }

  let posts: ExperiencePostRow[] = [];
  try {
    posts = await listMyExperiencePosts(userId);
  } catch {
    // table may not exist yet
  }

  const invitation = await getShowcaseInvitationForUser(userId).catch(() => null);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="经验文章"
        description="经验文章与成果分开管理，且需超级管理员邀请后才能填写。"
      />
      <ExperiencePostList posts={posts} canContribute={Boolean(invitation)} />
    </div>
  );
}
