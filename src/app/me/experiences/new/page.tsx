import { ExperiencePostEditor } from "@/components/profile/experience-post-editor";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { getSessionUser } from "@/lib/auth/session";
import { getShowcaseInvitationForUser } from "@/server/repositories/hall-of-fame-repository";

export default async function NewExperiencePostPage() {
  const sessionUser = await getSessionUser();
  const invitation = await getShowcaseInvitationForUser(sessionUser.id!).catch(
    () => null,
  );

  if (!invitation) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="个人中心"
          title="新建经验文章"
          description="经验文章需在受邀后填写。"
        />
        <EmptyState
          title="暂未开放填报"
          description="请联系超级管理员发出名人堂邀请，受邀后才能撰写经验文章。"
        />
      </div>
    );
  }

  return <ExperiencePostEditor />;
}
