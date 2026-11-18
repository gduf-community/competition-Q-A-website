import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { adminHallOfFamePhotoRequestsQuerySchema } from "@/lib/contracts/hall-of-fame";
import { withApiGuard } from "@/lib/security/api-guard";
import { hallPhotoErrorResponse } from "@/server/services/hall-of-fame-photo-http";
import { listHallPhotoReviews } from "@/server/services/hall-of-fame-photo-review-service";

export function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:photo:list",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user) && !hasRole(user, "supervisor")) throw new Error("Forbidden.");
    },
    rateLimit: { namespace: "api:hall-of-fame:photo:list", limit: 60, windowMs: 60_000, requireDistributedInProduction: true },
    onError: hallPhotoErrorResponse,
  }, async ({ request: guarded, sessionUser }) => {
    const params = new URL(guarded.url).searchParams;
    const parsed = adminHallOfFamePhotoRequestsQuerySchema.safeParse(Object.fromEntries(params));
    if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1) ||
        (parsed.data.page ?? 1) > 10_000) {
      return Response.json({ code: "INVALID_INPUT", message: "请核对换照筛选条件。" }, { status: 400 });
    }
    const { status, page = 1, pageSize = 20 } = parsed.data;
    return Response.json(await listHallPhotoReviews(status, page, pageSize, isSuperAdminRole(sessionUser)));
  });
}
