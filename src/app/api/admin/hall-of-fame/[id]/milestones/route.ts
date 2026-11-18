import { z } from "zod";

import { isSuperAdminRole } from "@/lib/auth/authorization";
import { HALL_OF_FAME_ERROR_STATUS, hallOfFameMilestoneCreateRequestSchema } from "@/lib/contracts/hall-of-fame";
import { withApiGuard } from "@/lib/security/api-guard";
import { HallEnrollmentError, readEnrollmentJson } from "@/server/services/hall-of-fame-enrollment-service";
import { addHallOfFameMilestone } from "@/server/services/hall-of-fame-management-service";

export function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:milestone", auth: true,
    requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user)) throw new Error("Forbidden.");
    },
    rateLimit: {
      namespace: "api:admin:hall-of-fame:milestone", limit: 10, windowMs: 60_000,
      requireDistributedInProduction: true,
    },
    onError(error) {
      if (error instanceof HallEnrollmentError) {
        return Response.json({ code: error.code, message: error.message }, { status: HALL_OF_FAME_ERROR_STATUS[error.code] });
      }
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        return Response.json({ code: "INVALID_INPUT", message: "请核对履历资料。" }, { status: 400 });
      }
      return Response.json({ code: "UNAVAILABLE", message: "履历服务暂不可用。" }, { status: 503 });
    },
  }, async ({ request: guarded, sessionUser }) => {
    const id = z.string().uuid().parse((await ctx.params).id);
    const input = hallOfFameMilestoneCreateRequestSchema.parse(await readEnrollmentJson(guarded));
    const data = await addHallOfFameMilestone(id, sessionUser.id!, input);
    return Response.json({ data }, { status: 201 });
  });
}
