import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { ExperiencePostList } from "@/components/profile/experience-post-list";
import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import type { ExperiencePostRow } from "@/lib/contracts/profiles";
import { listMyExperiencePosts } from "@/server/repositories/experience-post-repository";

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
    // Table may not exist yet.
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="经验文章"
        description="经验文章与成果分开管理。文章只能由超级管理员发起邀请并绑定比赛，个人可继续编辑、提交、撤回或删除自己的文章。"
      />
      <ExperiencePostList posts={posts} />
    </div>
  );
}
