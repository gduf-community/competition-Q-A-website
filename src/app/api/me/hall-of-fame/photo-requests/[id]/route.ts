import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { hallPhotoErrorResponse } from "@/server/services/hall-of-fame-photo-http";
import { withdrawHallPhotoRequest } from "@/server/services/hall-of-fame-photo-review-service";

export function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:me:hall-of-fame:photo:withdraw",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:hall-of-fame:photo:withdraw", limit: 10, windowMs: 60_000, requireDistributedInProduction: true },
    onError: hallPhotoErrorResponse,
  }, async ({ sessionUser }) => {
    const id = z.string().uuid().parse((await context.params).id);
    await withdrawHallPhotoRequest(id, sessionUser.id!);
    return Response.json({ success: true });
  });
}
