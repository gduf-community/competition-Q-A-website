
import { withApiGuard } from "@/lib/security/api-guard";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import { ClubValidationError } from "@/server/errors/club-errors";
import { createClubErrorHandler } from "@/app/api/club-error-response";

export async function DELETE(request: Request) {
  return withApiGuard(request, { scope: "api:clubs:admins:retired", auth: true, requireCurrentAuthorization: true,
    permission: sessionUser => assertCanManageClubAdmins(sessionUser),
    onError: createClubErrorHandler("社团授权入口已退役。"),
  }, async () => { throw new ClubValidationError("请在用户管理中配置社团授权。", "ASSIGNMENT_ENTRY_RETIRED", 410); });
}
