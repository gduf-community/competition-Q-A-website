import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReadRegistrationPII, getRegistrationDataScope, RegistrationDataError } from "@/server/permissions/registration-data-permissions";
import { getApplicationDetailForReview, getApplicationAccessMetadata } from "@/server/repositories/application-repository";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:applications:detail", auth: true, requireCurrentAuthorization: true,
    onError(error) {
      return jsonWithPrivateNoStore({ message: error instanceof RegistrationDataError ? error.message : "报名数据暂不可用。" },
        { status: error instanceof RegistrationDataError ? error.status : 503 });
    },
  }, async ({ sessionUser }) => {
    if (!getRegistrationDataScope(sessionUser).grants.length) throw new RegistrationDataError("无权读取报名个人信息。", 403);
    const { id } = await params;
    const metadata = await getApplicationAccessMetadata(id);
    if (!metadata) return jsonWithPrivateNoStore({ message: "报名记录不存在" }, { status: 404 });
    assertCanReadRegistrationPII(sessionUser, metadata.competitionId);
    const detail = await getApplicationDetailForReview(id);
    return detail ? jsonWithPrivateNoStore({ application: detail }) : jsonWithPrivateNoStore({ message: "报名记录不存在" }, { status: 404 });
  });
}
