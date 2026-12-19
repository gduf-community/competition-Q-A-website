import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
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
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new TeamError("INVALID_INPUT", "请求须为 JSON。", 422);
  const reader = request.body?.getReader();
  if (!reader) throw new TeamError("INVALID_INPUT", "请求体不能为空。", 422);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > maxBytes) { await reader.cancel(); throw new TeamError("INVALID_INPUT", "请求内容过长。", 422); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
export function teamQuery(request: Request) {
  const params = new URL(request.url).searchParams;
  const competitionId = params.get("competitionId") ? teamId(params.get("competitionId")!) : undefined;
  const rawStatus = params.get("status");
  const status = rawStatus ? z.enum(TEAM_APPLICATION_STATUSES).parse(rawStatus) : undefined;
  return { params, competitionId, status, page: parseTeamPage(params.get("page")) };
}
