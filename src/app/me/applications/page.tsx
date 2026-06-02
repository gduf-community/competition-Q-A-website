import { ApplicationStatusTimeline } from "@/components/competitions/application-status-timeline";
import { EmptyState } from "@/components/shared/empty-state";
import { PageHeader } from "@/components/shared/page-header";
import { getRoleLabel } from "@/lib/auth/role-utils";
import { getSessionUser } from "@/lib/auth/session";
import { listApplicationsByApplicantUserId } from "@/server/repositories/application-repository";

export default async function MyApplicationsPage() {
  const sessionUser = await getSessionUser();
  const applications = sessionUser.id
    ? await listApplicationsByApplicantUserId(sessionUser.id)
    : [];

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="个人中心"
        title="我的报名"
        description={`当前用户：${sessionUser.name}（${getRoleLabel(sessionUser.role)}）`}
      />
      {applications.length ? (
        <div className="space-y-4">
          {applications.map((application) => (
            <ApplicationStatusTimeline
              key={application.id}
              application={application}
            />
          ))}
        </div>
      ) : (
        <EmptyState
          title="还没有报名记录"
          description="先去赛事详情页提交报名，提交后会在这里展示审核状态。"
        />
      )}
    </div>
  );
}
