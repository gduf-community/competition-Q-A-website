import { NextResponse } from "next/server";
import { applicationRequestSchema, applicationFieldsSchema, verifiedTeamApplicationFieldsSchema } from "@/lib/contracts/applications";
import { applicationErrorResponse } from "../error-response";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { getApplicationAccessMetadata } from "@/server/repositories/application-repository";
import { updateApplicationService } from "@/server/services/application-service";
import { assertRegistrationTransition } from "@/server/services/application-status-service";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:applications:update",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:applications:update",
        limit: 6,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: error => applicationErrorResponse(error, "修改报名失败，请稍后再试。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await params;
      const editData = sessionUser.id && await getApplicationAccessMetadata(id, sessionUser.id);

      if (!editData) {
        return NextResponse.json(
          { message: "报名记录不存在。" },
          { status: 404 },
        );
      }

      if (editData.membershipSource !== "verified_team") assertRegistrationTransition(editData.status, "submitted");

      const input = await readApplicationJson(guardedRequest);
      if (input instanceof Response) return input;
      const isVerified = editData.membershipSource === "verified_team" || (input !== null && typeof input === "object" && "teamId" in input);
      const body = isVerified ? verifiedTeamApplicationFieldsSchema.parse(input) : applicationFieldsSchema.parse(input);
      if (!isVerified && editData.mode === "team" && !("teamName" in body && body.teamName?.trim())) {
        return NextResponse.json(
          { message: "团队报名必须填写团队名称。" },
          { status: 400 },
        );
      }
      if (editData.mode === "individual" && "teamMembers" in body && (body.teamMembers?.length ?? 0) > 0) {
        return NextResponse.json(
          { message: "个人报名不应包含队员信息。" },
          { status: 400 },
        );
      }
      const application = await updateApplicationService(id, applicationRequestSchema.parse({
        ...body,
        competitionId: editData.competitionId,
        mode: editData.mode,
      }), sessionUser, guardedRequest.headers.get("Idempotency-Key") ?? undefined);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "update_registration",
        targetType: "competition",
        targetId: editData.competitionId,
        sourcePage: `/api/applications/${id}`,
        metadata: {
          mode: editData.mode,
        },
      });

      return NextResponse.json({ application }, { status: 200 });
    },
  );
}
