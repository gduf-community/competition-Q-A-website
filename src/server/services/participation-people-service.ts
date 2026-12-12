import * as XLSX from "xlsx";
import { z } from "zod";
import { participationLimits } from "@/lib/admin/participation-metrics";
import { ParticipationError } from "@/lib/admin/participation-query";
import type { SessionUser } from "@/lib/auth/session";
import { readApplicationJson } from "@/lib/security/application-json";
import { withPrivateNoStoreHeaders } from "@/lib/security/response-headers";
import { neutralizeSpreadsheetCell } from "@/lib/security/spreadsheet";
import { getRegistrationDataScope } from "@/server/permissions/registration-data-permissions";
import { getParticipantRelations, getParticipants, type ParticipantFilter } from "@/server/repositories/participation-people-repository";
import { auditParticipationDisclosure, participationAccess, participationRequest } from "./participation-service";

type Action = "list" | "query" | "detail" | "export";

const privateFilters = z.object({
  name: z.string().trim().min(1).max(120).refine(name => !name.includes("\0")).optional(),
  participantId: z.uuid().optional(),
  cursor: z.uuid().optional(),
});

export async function readParticipantFilters(request: Request, params: URLSearchParams, action: Action, filter: ParticipantFilter) {
  const invalid = () => new ParticipationError(400, "INVALID_QUERY", "名单筛选无效，请从当前快照重新选择。");
  if (action === "list") {
    if (params.has("page") || params.getAll("cursor").length > 1) throw invalid();
    if (params.has("cursor")) {
      const cursor = z.uuid().safeParse(params.get("cursor"));
      if (!cursor.success || !params.has("snapshotToken")) throw invalid();
      filter.cursor = cursor.data;
      params.delete("cursor");
    }
    return {};
  }
  if (params.size) throw invalid();
  try {
    const raw = await readApplicationJson(request, "参赛人员");
    if (raw instanceof Response) return raw;
    const parsed = privateFilters.safeParse(raw);
    if (!parsed.success || !raw || typeof raw !== "object") throw invalid();
    Object.assign(filter, parsed.data);
    const values: Record<string, unknown> = { ...raw };
    delete values.name;
    delete values.participantId;
    delete values.cursor;
    if ("page" in values || (action === "detail") !== Boolean(filter.participantId)
      || (action !== "query" && (filter.cursor || "pageSize" in values))
      || ((filter.cursor || action !== "query") && !values.snapshotToken)) throw invalid();
    return values;
  } catch (error) {
    if (error instanceof SyntaxError) throw invalid();
    throw error;
  }
}

export function participantHistoryScope(actor: SessionUser) {
  const analytics = participationAccess(actor, null, "list");
  const pii = getRegistrationDataScope(actor).allowedCompetitionIds;
  return pii ? pii.filter(id => !analytics || analytics.includes(id)) : analytics;
}

export function participantWorkbook(participants: Awaited<ReturnType<typeof getParticipants>>["participants"]) {
  const values = participants.map(row => [
    row.name ?? "", row.college, row.major, row.grade, row.firstSubmittedAt,
    row.roles.join("、"), row.statuses.join("、"), row.teamNames.join("、"),
    String(row.relationCount), row.platformLinked ? "是" : "否",
  ].map(neutralizeSpreadsheetCell));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["姓名", "学院", "专业", "年级", "首次匹配提交（UTC）", "角色", "报名状态", "队伍", "关联申请数", "平台关联"], ...values,
  ]), "参赛学生");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "buffer" });
  if (bytes.length > participationLimits.maxResponseBytes) throw new ParticipationError(413, "RESPONSE_LIMIT", "导出文件过大，请缩小范围。");
  return new Response(bytes, withPrivateNoStoreHeaders({ headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": "attachment; filename=participants.xlsx",
  } }));
}

export async function participantRequest(request: Request, id: string, action: Action) {
  const filter: ParticipantFilter = {};
  const history = new Set<string>();
  return participationRequest(request, [id], async ({ tx, query, asOf, sessionUser, metadata, ids }) => {
    const competitionId = ids![0];
    const result = await getParticipants(tx, competitionId, query, asOf, filter, action === "export");
    if (action === "export") {
      const file = participantWorkbook(result.participants);
      await auditParticipationDisclosure(tx, sessionUser, [competitionId], "export", result.total);
      return file;
    }
    if (action === "detail") {
      const [participant] = result.participants;
      if (!participant) throw new ParticipationError(404, "NOT_FOUND", "该筛选范围内无此学生。");
      const relations = await getParticipantRelations(tx, competitionId, query, asOf, participant.participantId,
        participantHistoryScope(sessionUser));
      for (const row of relations) history.add(row.competitionId);
      return { ...metadata, participant, relations };
    }
    return { ...metadata, ...result };
  }, action === "export" ? "export" : "participants",
  params => readParticipantFilters(request, params, action, filter),
  current => {
    for (const competitionId of history) participationAccess(current, [competitionId], "participants");
  });
}
