import { readBoundedBody } from "@/lib/security/bounded-body";
import { z } from "zod";
import type { SessionUser } from "@/lib/auth/session";
import { OfficialAwardError } from "@/lib/contracts/official-awards";
import { withApiGuard } from "@/lib/security/api-guard";
import { hasValidServiceToken } from "@/lib/security/service-auth";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { assertCanManageOfficialAwards, getOfficialAwardsScope } from "@/server/permissions/official-awards-permissions";

export async function officialAwardRequest(request: Request, action: string, competitionFor: () => Promise<string>, handler: (actor: SessionUser) => Promise<unknown>) {
  if (!hasValidServiceToken(request.headers)) return jsonWithPrivateNoStore({ code: "UNTRUSTED_SERVICE", message: "服务身份无效。" }, { status: 403 });
  const response = await withApiGuard(request, {
    scope: `api:admin:official-awards:${action}`, auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    onError(error) {
      if (error instanceof OfficialAwardError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: error.status });
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError) return jsonWithPrivateNoStore({ code: "INVALID_INPUT", message: "请求参数不合法。" }, { status: 400 });
      if (error instanceof Error && error.name === "RateLimitExceededError") return jsonWithPrivateNoStore({ code: "RATE_LIMITED", message: "操作过于频繁。" }, { status: 429, headers: { "Retry-After": "60" } });
      return jsonWithPrivateNoStore({ code: "AWARD_SERVICE_UNAVAILABLE", message: "获奖或审计服务暂不可用。" }, { status: 503 });
    },
  }, async ({ sessionUser }) => {
    if (!getOfficialAwardsScope(sessionUser).grants.length) assertCanManageOfficialAwards(sessionUser);
    const competitionId = await competitionFor();
    assertCanManageOfficialAwards(sessionUser, competitionId);
    await enforceRateLimit({ namespace: `official-awards:${action}`, key: `${sessionUser.id}:${competitionId}`, limit: action === "export" ? 10 : request.method === "GET" ? 60 : 30, windowMs: 60_000 });
    const value = await handler(sessionUser);
    return value instanceof Response ? value : jsonWithPrivateNoStore(value);
  });
  if (!response.ok) {
    const body = await response.clone().json();
    if (!body.code) return jsonWithPrivateNoStore({ code: response.status === 401 ? "AUTH_REQUIRED" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "AWARD_SERVICE_UNAVAILABLE" : "REQUEST_DENIED", message: body.message }, { status: response.status, headers: response.headers });
  }
  return response;
}

export async function readOfficialAwardBody(request: Request, limit: number, overflow = "请求正文超出限额。") {
  const bytes = await readBoundedBody(request, limit);
  if (bytes === "BODY_LIMIT") throw new OfficialAwardError(bytes, 413, overflow);
  if (typeof bytes === "string") throw new OfficialAwardError("INVALID_BODY", 400, "请求正文读取失败，请重试。");
  if (!request.body) throw new OfficialAwardError("INVALID_BODY", 400, "请求正文不能为空。");
  return bytes;
}

export async function readOfficialAwardJson(request: Request) {
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers.get("content-type") ?? "")) throw new OfficialAwardError("INVALID_CONTENT_TYPE", 400, "仅接受 JSON 请求。");
  const bytes = await readOfficialAwardBody(request, 256 * 1024);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
