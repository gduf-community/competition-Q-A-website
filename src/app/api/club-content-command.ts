import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { buildClubPermissionActor, assertCanManageClubContent, assertCanReviewClubContent } from "@/server/permissions/club-permissions";
import { executeClubContentAction } from "@/server/services/club-content-service";
import { getClubContentWriteState } from "@/server/repositories/club-repository";
import { ClubValidationError, ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler, readBoundedJson } from "./club-error-response";

export function clubContentCommand(action: "publish" | "offline" | "delete" | "archive" | "retired") {
  return async (request: Request, context: { params: Promise<{ id: string; clubSlug?: string }> }) => {
    const { id, clubSlug: pathSlug } = await context.params;
    return withApiGuard(request, {
      scope: `api:clubs:contents:${action}`, auth: true, requireCurrentAuthorization: true,
      rateLimit: { namespace: `api:clubs:contents:${action}`, limit: 30, windowMs: 60_000 },
      onError: createClubErrorHandler("社团内容操作失败。"),
    }, async ({ request: guardedRequest, sessionUser }) => {
      const actor = buildClubPermissionActor(sessionUser);
      if (pathSlug && action === "offline" && actor.roles.includes("business_admin")) assertCanReviewClubContent(actor);
      else if (pathSlug) assertCanManageClubContent(actor, pathSlug);
      else assertCanReviewClubContent(actor);
      const current = await getClubContentWriteState(id);
      if (!current || (pathSlug && current.clubSlug !== pathSlug)) throw new ClubNotFoundError("内容不存在。");
      if (action === "retired") throw new ClubValidationError("社团审核流程已退役，请进入后台直接发布。", "WORKFLOW_RETIRED", 410);
      const data = await executeClubContentAction(id, actor, pathSlug ?? current.clubSlug, action, await readBoundedJson(guardedRequest), {
        ipAddress: resolveClientIp(guardedRequest), userAgent: guardedRequest.headers.get("user-agent"), operatorName: sessionUser.name,
      });
      return jsonWithPrivateNoStore({ data });
    });
  };
}
