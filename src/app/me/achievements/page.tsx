import { getSessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import { listMyAwards } from "@/server/repositories/award-showcase-repository";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/empty-state";
import { MyAwardList } from "@/components/profile/my-award-list";

export default async function MyAchievementsPage() {
  const sessionUser = await getSessionUser();
  const userId = sessionUser.id!;

  if (!isDatabaseConfigured()) {
    return (
      <div className="space-y-8">
        <PageHeader
          eyebrow="个人中心"
          title="我的成果"
          description="管理获奖证书，上传奖状图片"
        />
        <EmptyState
          title="数据库未配置"
          description="奖状功能需要数据库支持，请联系管理员配置。"
        />
      </div>
    );
  }

  let awards: Awaited<ReturnType<typeof listMyAwards>> = [];
  try {
    awards = await listMyAwards(userId);
  } catch {
    // table may not exist yet
  }

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="我的成果"
        description="管理获奖证书，上传奖状图片。审核通过的奖状将展示在首页作品墙。"
      />
      <MyAwardList awards={awards} />
    </div>
  );
}
