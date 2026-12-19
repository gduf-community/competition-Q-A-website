import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { readLimitedJson } from "@/lib/security/application-json";
import { TeamError } from "@/lib/team-policy";
import type { SessionUser } from "@/lib/auth/session";
import { TEAM_APPLICATION_STATUSES } from "@/lib/contracts/teams";
import { parseTeamPage } from "@/server/repositories/team-repository";

function teamErrorResponse(error: unknown) {
  if (error instanceof TeamError) return NextResponse.json({ code: error.code, message: error.message }, { status: error.status });
  if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ code: "INVALID_INPUT", message: "请求参数不合法，请检查后重试。" }, { status: 422 });
  return NextResponse.json({ code: "SERVICE_UNAVAILABLE", message: "组队服务暂不可用，请稍后重试。" }, { status: 503 });
}
export function teamApi(request: Request, handler: (request: Request, actor: SessionUser) => Promise<unknown>) {
  return withApiGuard(request, {
    scope: "api:teams", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "teams:" + request.method, limit: request.method === "GET" ? 120 : 30, windowMs: 60_000 },
    onError: teamErrorResponse,
  }, async ({ request: guardedRequest, sessionUser }) => NextResponse.json(await handler(guardedRequest, sessionUser)));
}
export function publicTeamApi(request: Request, handler: (request: Request, actor: SessionUser) => Promise<unknown>) {
  return withApiGuard(request, {
    scope: "api:teams:public", auth: false, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "teams:public", limit: 120, windowMs: 60_000 },
    onError: teamErrorResponse,
  }, async ({ request: guardedRequest, sessionUser }) => NextResponse.json(await handler(guardedRequest, sessionUser)));
}
export function teamId(value: string) { return z.uuid().parse(value).toLowerCase(); }
export function teamContext(request: Request, actor: SessionUser) {
  return { actor, idempotencyKey: request.headers.get("Idempotency-Key") ?? "", requestId: randomUUID() };
}
export async function readTeamJson(request: Request, maxBytes = 16_384) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new TeamError("INVALID_INPUT", "请求须为 JSON。", 422);
  if (!request.body) throw new TeamError("INVALID_INPUT", "请求体不能为空。", 422);
  const body = await readLimitedJson(request, "组队", maxBytes);
  // Team clients use the existing 422 contract for invalid input.
  if (body instanceof Response)
    throw new TeamError("INVALID_INPUT", body.status === 413 ? "请求内容过长。" : "请求已中断，请重试。", 422);
  return body;
}
export function teamQuery(request: Request) {
  const params = new URL(request.url).searchParams;
  const competitionId = params.get("competitionId") ? teamId(params.get("competitionId")!) : undefined;
  const rawStatus = params.get("status");
  const status = rawStatus ? z.enum(TEAM_APPLICATION_STATUSES).parse(rawStatus) : undefined;
  return { params, competitionId, status, page: parseTeamPage(params.get("page")) };
}
