import { z } from "zod";
import { isSuperAdminRole } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { hallPhotoErrorResponse } from "@/server/services/hall-of-fame-photo-http";
import { readHallPhotoPreview } from "@/server/services/hall-of-fame-photo-review-service";

export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:photo:preview",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user)) throw new Error("Forbidden.");
    },
    rateLimit: { namespace: "api:hall-of-fame:photo:preview", limit: 30, windowMs: 60_000, requireDistributedInProduction: true },
    onError: hallPhotoErrorResponse,
  }, async () => {
    const id = z.string().uuid().parse((await context.params).id);
    const bytes = await readHallPhotoPreview(id);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp" } });
  });
}
