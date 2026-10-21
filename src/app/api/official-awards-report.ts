import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { awardUuid, OfficialAwardError } from "@/lib/contracts/official-awards";
import { withApiGuard } from "@/lib/security/api-guard";
import { hasValidServiceToken } from "@/lib/security/service-auth";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { jsonWithPrivateNoStore, withPrivateNoStoreHeaders } from "@/lib/security/response-headers";
import { readOfficialAwardReport, officialAwardReportFile } from "@/server/repositories/official-awards-report-repository";
import { getDb } from "@/lib/db/client";
import { eventLogs } from "@/lib/db/schema";

export async function officialAwardReportRequest(request: Request, mode: "summary" | "person" | "me", download = false, personId?: string) {
  if (!hasValidServiceToken(request.headers)) return jsonWithPrivateNoStore({ code: "UNTRUSTED_SERVICE", message: "服务身份无效。" }, { status: 403 });
  const deniedRequestId = randomUUID();
  let actorId: string | null = null;
  const response = await withApiGuard(request, {
    scope: `api:official-awards:report:${mode}`, auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    onError(error) {
      const status = error instanceof OfficialAwardError ? error.status : error instanceof z.ZodError ? 400 : error instanceof Error && error.name === "RateLimitExceededError" ? 429 : 503;
      return jsonWithPrivateNoStore({ code: error instanceof OfficialAwardError ? error.code : status === 400 ? "INVALID_INPUT" : status === 429 ? "RATE_LIMITED" : "AWARD_SERVICE_UNAVAILABLE",
        message: error instanceof OfficialAwardError ? error.message : status === 400 ? "查询参数不合法。" : status === 429 ? "请求过于频繁。" : "授权或审计服务暂不可用。" }, { status, headers: status === 429 ? { "Retry-After": "60" } : {} });
    },
  }, async ({ sessionUser }) => {
    actorId = sessionUser.id!;
    await enforceRateLimit({ namespace: `official-awards:report:${download ? "export" : "read"}`, key: sessionUser.id!, limit: download ? 10 : 60, windowMs: 60_000 });
    const params = new URL(request.url).searchParams;
    if ([...params.keys()].some(key => params.getAll(key).length !== 1)) throw new OfficialAwardError("INVALID_INPUT", 400, "查询参数不得重复。");
    if (mode === "person") awardUuid.parse(personId);
    const { report, requestId } = await readOfficialAwardReport(sessionUser, mode, Object.fromEntries(params), personId, download);
    const headers = { "X-Request-Id": requestId, "X-Award-Dataset-Version": report.datasetVersion };
    if (!download) return jsonWithPrivateNoStore(report, { headers });
    const format = z.enum(["csv", "xlsx"]).parse(params.get("format"));
    return new NextResponse(new Uint8Array(officialAwardReportFile(report, format)), withPrivateNoStoreHeaders({ headers: { ...headers,
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename=official-awards-${mode}.${format}` } }));
  });
  if (!response.ok) {
    try {
      await getDb().insert(eventLogs).values({ userId: actorId, eventType: `official_awards.${mode}.denied`, targetType: "official_awards",
        sourcePage: mode === "me" ? "/api/me/official-awards" : "/api/admin/official-awards",
        metadataJson: { requestId: deniedRequestId, actorId, filterHash: createHash("sha256").update(new URL(request.url).search).digest("hex"), format: download ? "download" : "json", rowCount: 0, outcome: "denied", status: response.status } });
      response.headers.set("X-Request-Id", deniedRequestId);
    } catch { return jsonWithPrivateNoStore({ code: "AWARD_SERVICE_UNAVAILABLE", message: "授权或审计服务暂不可用。" }, { status: 503 }); }
  }
  // Guard's early 401/403/503 paths must also be private.
  for (const [key, value] of new Headers(withPrivateNoStoreHeaders().headers)) response.headers.set(key, value);
  return response;
}
