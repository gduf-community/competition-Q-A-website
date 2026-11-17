import { meHallOfFamePhotoRequestCreateSchema } from "@/lib/contracts/hall-of-fame";
import { withApiGuard } from "@/lib/security/api-guard";
import { hallPhotoErrorResponse } from "@/server/services/hall-of-fame-photo-http";
import { readEnrollmentJson } from "@/server/services/hall-of-fame-enrollment-service";
import { listMyHallPhotoRequests, submitHallPhotoRequest } from "@/server/services/hall-of-fame-photo-review-service";

export function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:hall-of-fame:photo:list",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    onError: hallPhotoErrorResponse,
  }, async ({ sessionUser }) => Response.json(await listMyHallPhotoRequests(sessionUser.id!)));
}

export function POST(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:hall-of-fame:photo:apply",
    auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:hall-of-fame:photo:apply", limit: 5, windowMs: 60_000, requireDistributedInProduction: true },
    onError: hallPhotoErrorResponse,
  }, async ({ request: guarded, sessionUser }) => {
    const input = meHallOfFamePhotoRequestCreateSchema.parse(await readEnrollmentJson(guarded));
    return Response.json({ data: await submitHallPhotoRequest(sessionUser.id!, input) }, { status: 201 });
  });
}
