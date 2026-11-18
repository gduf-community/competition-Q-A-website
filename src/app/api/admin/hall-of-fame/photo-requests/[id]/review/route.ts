import { z } from "zod";
import { isSuperAdminRole } from "@/lib/auth/authorization";
import { hallOfFamePhotoReviewRequestSchema } from "@/lib/contracts/hall-of-fame";
import { withApiGuard } from "@/lib/security/api-guard";
import { hallPhotoErrorResponse } from "@/server/services/hall-of-fame-photo-http";
import { readEnrollmentJson } from "@/server/services/hall-of-fame-enrollment-service";
import { reviewHallPhotoRequest } from "@/server/services/hall-of-fame-photo-review-service";

export function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:photo:review",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user)) throw new Error("Forbidden.");
    },
    rateLimit: { namespace: "api:hall-of-fame:photo:review", limit: 20, windowMs: 60_000, requireDistributedInProduction: true },
    onError: hallPhotoErrorResponse,
  }, async ({ request: guarded, sessionUser }) => {
    const id = z.string().uuid().parse((await context.params).id);
    const input = hallOfFamePhotoReviewRequestSchema.parse(await readEnrollmentJson(guarded));
    const request = await reviewHallPhotoRequest(id, sessionUser.id!, input);
    return Response.json({ data: { request } });
  });
}
