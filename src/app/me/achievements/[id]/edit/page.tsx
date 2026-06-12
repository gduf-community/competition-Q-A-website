import { notFound } from "next/navigation";

import { ExperiencePostEditor } from "@/components/profile/experience-post-editor";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { getSessionUser } from "@/lib/auth/session";
import { getMyExperiencePost } from "@/server/repositories/experience-post-repository";
import { getShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";

interface EditPageProps {
  params: Promise<{ id: string }>;
}

export default async function EditExperiencePostPage({
  params,
}: EditPageProps) {
  const sessionUser = await getSessionUser();
  const invitation = await getShowcaseInvitationForUser(sessionUser.id!).catch(
    () => null,
  );

  if (!invitation) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="个人中心"
          title="编辑经验文章"
          description="经验文章需在受邀后填写。"
        />
        <EmptyState
          title="暂未开放填报"
          description="请联系超级管理员发出名人堂邀请，受邀后才能编辑经验文章。"
        />
      </div>
    );
  }

  const { id } = await params;
  const post = await getMyExperiencePost(sessionUser.id!, id);

  if (!post) {
    notFound();
  }

  if (post.status !== "draft" && post.status !== "offline") {
    notFound();
  }

  return (
    <ExperiencePostEditor
      postId={post.id}
      defaultValues={{
        title: post.title,
        competitionTitle: post.competitionTitle ?? "",
        awardLevel: post.awardLevel ?? "",
        content: post.content,
      }}
    />
  );
}
