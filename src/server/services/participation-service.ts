import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { readApplicationJson } from "@/lib/security/application-json";
import { canReadAnalytics, hasGlobalDashboardScope } from "@/lib/auth/authorization";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { participationLimits } from "@/lib/admin/participation-metrics";
import { parseParticipationQuery, ParticipationError, validateCompetitionSelection, type ParticipationQuery, type ParticipationView } from "@/lib/admin/participation-query";
import type { ParticipationMetadata } from "@/lib/admin/participation-types";
import { eventLogs } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanReadRegistrationPII, assertCanExportRegistrationPII, REGISTRATION_DATA_POLICY_VERSION, RegistrationDataError } from "@/server/permissions/registration-data-permissions";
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

/** Commit a receipt before releasing an export or intersection. Never log filters or student identities. */
export async function auditParticipationDisclosure(tx: ParticipationTx, actor: SessionUser, ids: string[],
  view: "export" | "intersection", rowCount: number) {
  const grants = ids.map(id => view === "export" ? assertCanExportRegistrationPII(actor, id) : assertCanReadRegistrationPII(actor, id));
  const [receipt] = await tx.insert(eventLogs).values({
    userId: actor.id, eventType: "admin.participation." + view, targetType: "competition", targetId: ids[0],
    metadataJson: { requestId: randomUUID(), competitionIds: ids, grantIds: grants.map(grant => grant.id),
      rowCount, policyVersion: REGISTRATION_DATA_POLICY_VERSION, outcome: "authorized" },
  }).returning({ id: eventLogs.id });
  if (!receipt?.id) throw new ParticipationError(503, "AUDIT_UNAVAILABLE", "审计服务暂不可用。");
}

async function readIntersectionSelection(request: Request) {
  const invalid = () => new ParticipationError(400, "INVALID_SELECTION", "请选择矩阵内两场不同比赛并提供快照。");
  if (new URL(request.url).searchParams.size) throw invalid();
  try {
    const raw = await readApplicationJson(request, "共同人员");
    if (raw instanceof Response) return raw;
    const parsed = z.looseObject({ ids: z.array(z.uuid()).min(2).max(participationLimits.maxRelations),
      leftId: z.uuid(), rightId: z.uuid(), snapshotToken: z.string() }).safeParse(raw);
    if (!parsed.success) throw invalid();
    const { ids, leftId, rightId, ...filters } = parsed.data;
    const pair = [leftId.toLowerCase(), rightId.toLowerCase()];
    const matrix = validateCompetitionSelection(ids, "relations", null)!;
    if (pair[0] === pair[1] || pair.some(id => !matrix.includes(id))) throw invalid();
    return { pair, matrix, filters };
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }
}

interface ParticipationContext {
  tx: ParticipationTx; query: ParticipationQuery; asOf: string; metadata: ParticipationMetadata;
  sessionUser: SessionUser; ids: string[] | null; selected: number; pair?: string[];
}

export async function participationRequest(request: Request, requested: string[] | null,
  read: (context: ParticipationContext) => Promise<unknown>, view: ParticipationView,
  body?: Record<string, unknown> | ((params: URLSearchParams) => Promise<Record<string, unknown> | Response>),
  recheck?: (current: SessionUser) => void) {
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
    // Pin the full matrix and separately authorize the two rosters. Unrelated
    // matrix entries require aggregate access only, including at release time.
    const selection = view === "intersection" ? await readIntersectionSelection(request) : undefined;
    if (selection instanceof Response) return selection;
    const scope = selection?.matrix ?? requested;
    const access = (actor: SessionUser) => {
      const ids = participationAccess(actor, scope, selection ? "relations" : view);
      if (selection) participationAccess(actor, selection.pair, "intersection");
      return ids;
    };
    const ids = access(sessionUser);
    const params = new URL(request.url).searchParams;
    const values = typeof body === "function" ? await body(params) : body;
    if (values instanceof Response) return values;
    const query = parseParticipationQuery(params, view, selection?.filters ?? values);
    if (activeQueries >= 4) return jsonWithPrivateNoStore({ code: "ANALYTICS_BUSY", message: "统计服务繁忙，请稍后重试。" },
      { status: 503, headers: { "Retry-After": "5" } });
    activeQueries++;
    try {
      const result = await getDb().transaction(async tx => {
        await tx.execute(sql`SET LOCAL statement_timeout = '2s'`);
        await tx.execute(sql`SET LOCAL lock_timeout = '500ms'`);
        const { metadata, selected } = await participationSnapshot(tx, ids, query, sessionUser.id!);
        if (scope && selected !== scope.length) throw new ParticipationError(404, "NOT_FOUND", "比赛不存在。");
        return read({ tx, query, asOf: metadata.asOf, metadata, sessionUser, ids, selected, pair: selection?.pair });
      }, { isolationLevel: "repeatable read", accessMode: view === "export" || view === "intersection" ? "read write" : "read only" });
      const current = await getSessionUser({ requireCurrentAuthorization: true });
      const refreshed = access(current);
      if (current.id !== sessionUser.id || (ids === null ? refreshed !== null : refreshed && ids.some(id => !refreshed.includes(id)))) {
        throw new ParticipationError(403, "SCOPE_CHANGED", "授权已变更，请重新加载。");
      }
      recheck?.(current);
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
