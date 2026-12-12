import { sql } from "drizzle-orm";
import { canReadAnalytics, hasGlobalDashboardScope } from "@/lib/auth/authorization";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { participationLimits } from "@/lib/admin/participation-metrics";
import { parseParticipationQuery, ParticipationError, validateCompetitionSelection, type ParticipationQuery, type ParticipationView } from "@/lib/admin/participation-query";
import type { ParticipationMetadata } from "@/lib/admin/participation-types";
import { getDb } from "@/lib/db/client";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReadRegistrationPII, assertCanExportRegistrationPII, RegistrationDataError } from "@/server/permissions/registration-data-permissions";
import { participationSnapshot, type ParticipationTx } from "@/server/repositories/participation-repository";

let activeQueries = 0;
export function participationAccess(actor: SessionUser, ids: string[] | null, view: ParticipationView) {
  if (!actor.id || !canReadAnalytics(actor)) throw new ParticipationError(403, "FORBIDDEN", "无权读取统计数据。");
  const global = actor.roles.some(role => canReadAnalytics(role) && hasGlobalDashboardScope(role));
  const scoped = validateCompetitionSelection(ids, view, global ? null : actor.scopedCompetitionIds);
  if (view === "participants" || view === "intersection" || view === "export") {
    for (const id of scoped ?? []) {
      if (view === "export") assertCanExportRegistrationPII(actor, id);
      else assertCanReadRegistrationPII(actor, id);
    }
  }
  return scoped;
}

export function participationCapabilities(actor: SessionUser, id: string) {
  let canReadParticipants = false, canExportParticipants = false;
  try {
    assertCanReadRegistrationPII(actor, id);
    canReadParticipants = true;
    assertCanExportRegistrationPII(actor, id);
    canExportParticipants = true;
  } catch (error) { if (!(error instanceof RegistrationDataError)) throw error; }
  return { canReadParticipants, canExportParticipants };
}

interface ParticipationContext {
  tx: ParticipationTx; query: ParticipationQuery; asOf: string; metadata: ParticipationMetadata;
  sessionUser: SessionUser; ids: string[] | null; selected: number;
}

export async function participationRequest(request: Request, requested: string[] | null,
  read: (context: ParticipationContext) => Promise<unknown>, view: ParticipationView,
  body?: Record<string, unknown>) {
  const response = await withApiGuard(request, {
    scope: "api:admin:participation", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: view === "export" ? "analytics:export" : "analytics:participation",
      limit: view === "export" ? 10 : 60, windowMs: 60_000 },
    onError(error) {
      if (error instanceof ParticipationError || error instanceof RegistrationDataError) {
        return jsonWithPrivateNoStore({ code: error instanceof ParticipationError ? error.code : error.status === 403 ? "FORBIDDEN" : "RESULT_LIMIT",
          message: error.message }, { status: error.status });
      }
      return jsonWithPrivateNoStore({ code: "ANALYTICS_UNAVAILABLE", message: "统计暂不可用，请稍后重试。" },
        { status: 503, headers: { "Retry-After": "5" } });
    },
  }, async ({ sessionUser }) => {
    const ids = participationAccess(sessionUser, requested, view);
    const query = parseParticipationQuery(new URL(request.url).searchParams, view, body);
    if (activeQueries >= 4) return jsonWithPrivateNoStore({ code: "ANALYTICS_BUSY", message: "统计服务繁忙，请稍后重试。" },
      { status: 503, headers: { "Retry-After": "5" } });
    activeQueries++;
    try {
      const result = await getDb().transaction(async tx => {
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        const { metadata, selected } = await participationSnapshot(tx, ids, query, sessionUser.id!);
        if (requested && selected !== requested.length) throw new ParticipationError(404, "NOT_FOUND", "比赛不存在。");
        return read({ tx, query, asOf: metadata.asOf, metadata, sessionUser, ids, selected });
      }, { isolationLevel: "repeatable read", accessMode: view === "export" || view === "intersection" ? "read write" : "read only" });
      const current = await getSessionUser({ requireCurrentAuthorization: true });
      const refreshed = participationAccess(current, requested, view);
      if (current.id !== sessionUser.id || (ids === null ? refreshed !== null : refreshed && ids.some(id => !refreshed.includes(id)))) {
        throw new ParticipationError(403, "SCOPE_CHANGED", "授权已变更，请重新加载。");
      }
      if (result instanceof Response) return result;
      if (Buffer.byteLength(JSON.stringify(result)) > participationLimits.maxResponseBytes) {
        throw new ParticipationError(413, "RESPONSE_LIMIT", "响应超出上限，请缩小范围。");
      }
      return jsonWithPrivateNoStore(result);
    } finally { activeQueries--; }
  });
  if (response.status === 503 && !(await response.clone().json().catch(() => null))?.code) {
    return jsonWithPrivateNoStore({ code: "ANALYTICS_UNAVAILABLE", message: "服务暂不可用，请稍后重试。" }, { status: 503 });
  }
  return response;
}
