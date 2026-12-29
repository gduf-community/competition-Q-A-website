import { z } from "zod";
import { awardPageQuery, awardUuid, OfficialAwardError } from "@/lib/contracts/official-awards";
import { withApiGuard } from "@/lib/security/api-guard";
import { hasValidServiceToken } from "@/lib/security/service-auth";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { getAwardImportCompetition, getOfficialAwardImportPreview } from "@/server/repositories/official-awards-import-repository";
import { assertCanManageOfficialAwards } from "@/server/permissions/official-awards-permissions";

export async function GET(request: Request, { params }: { params: Promise<{ batchId: string }> }) {
  if (!hasValidServiceToken(request.headers)) return jsonWithPrivateNoStore({ code: "UNTRUSTED_SERVICE", message: "服务身份无效。" }, { status: 403 });
  const response = await withApiGuard(request, {
    scope: "api:admin:official-awards:preview", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "official-awards:preview", limit: 60, windowMs: 60_000 },
    onError(error) {
      if (error instanceof OfficialAwardError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: error.status });
      if (error instanceof z.ZodError) return jsonWithPrivateNoStore({ code: "INVALID_INPUT", message: "分页或批次编号不合法。" }, { status: 400 });
      return jsonWithPrivateNoStore({ code: "AWARD_SERVICE_UNAVAILABLE", message: "批次或审计服务暂不可用。" }, { status: 503 });
    },
  }, async ({ sessionUser }) => {
    const batchId = awardUuid.parse((await params).batchId);
    const searchParams = new URL(request.url).searchParams;
    if (new Set(searchParams.keys()).size !== [...searchParams.keys()].length) throw new OfficialAwardError("INVALID_INPUT", 400, "不允许重复查询参数。");
    const query = awardPageQuery.parse(Object.fromEntries(searchParams));
    assertCanManageOfficialAwards(sessionUser, await getAwardImportCompetition(batchId));
    return jsonWithPrivateNoStore(await getOfficialAwardImportPreview(sessionUser, batchId, query.cursor, query.limit, true));
  });
  if (!response.ok) {
    const body = await response.clone().json();
    if (!body.code) return jsonWithPrivateNoStore({ code: response.status === 401 ? "AUTH_REQUIRED" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "AWARD_SERVICE_UNAVAILABLE" : "REQUEST_DENIED", message: body.message }, { status: response.status, headers: response.headers });
  }
  return response;
}
