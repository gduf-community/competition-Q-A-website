
import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  listClubAdmins,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError, ClubValidationError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";





export async function GET(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:admins:list",
      auth: true,
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: createClubErrorHandler("获取社团管理员失败。"),
    },
    async () => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }
      const admins = await listClubAdmins(clubSlug);
      return jsonWithPrivateNoStore({ data: admins });
    },
  );
}

export async function POST(request: Request) {
  return withApiGuard(request, { scope: "api:clubs:admins:retired", auth: true, requireCurrentAuthorization: true,
    permission: sessionUser => assertCanManageClubAdmins(sessionUser),
    onError: createClubErrorHandler("社团授权入口已退役。"),
  }, async () => { throw new ClubValidationError("请在用户管理中配置社团授权。", "ASSIGNMENT_ENTRY_RETIRED", 410); });
}
