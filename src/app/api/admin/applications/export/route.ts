import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { eventLogs } from "@/lib/db/schema";
import { assertCanExportRegistrationPII, getRegistrationDataScope, REGISTRATION_DATA_POLICY_VERSION, RegistrationDataError } from "@/server/permissions/registration-data-permissions";
import * as XLSX from "xlsx";

import { withApiGuard } from "@/lib/security/api-guard";
import { neutralizeSpreadsheetCell } from "@/lib/security/spreadsheet";
import {
  jsonWithPrivateNoStore,
  withPrivateNoStoreHeaders,
} from "@/lib/security/response-headers";
import { reportApiError } from "@/lib/server/observability";
import {
  listApplicationsForExport,
  listRegistrationTeamMembersForExport,
} from "@/server/repositories/application-repository";

function csvEscape(value: string) {
  const escaped = neutralizeSpreadsheetCell(value).replace(/"/g, "\"\"");
  return `"${escaped}"`;
}

type ExportTeamMember = {
  isLeader: boolean;
  memberRole: string | null;
  name: string;
  studentNo: string | null;
  college: string | null;
  major: string | null;
  grade: string | null;
  phone: string | null;
  email: string | null;
};

function listNonLeaderMembers(teamMembers: ExportTeamMember[]) {
  return teamMembers.filter(
    (member) => !member.isLeader && member.memberRole !== "advisor",
  );
}

function listAdvisorMembers(teamMembers: ExportTeamMember[]) {
  return teamMembers.filter((member) => member.memberRole === "advisor");
}

async function exportResponse(request: Request, audit: { grantId: string | null; rowCount: number }) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:export",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:admin:applications:export",
        limit: 10,
        windowMs: 60_000,
        message: "导出报名数据过于频繁，请稍后再试。",
      },
      onError(error) {
        if (error instanceof SearchQueryError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: 400 });
        return jsonWithPrivateNoStore(
          { message: error instanceof RegistrationDataError ? error.message : "导出报名数据暂不可用。" },
          { status: error instanceof RegistrationDataError ? error.status : 503 },
        );
      },
    },
    async ({ sessionUser }) => {
      const url = new URL(request.url);
      if ([...url.searchParams.keys()].some(key => !["competitionId", "format", "q", "keyword", "mode", "status"].includes(key))) throw new SearchQueryError("INVALID_QUERY", "导出搜索参数不合法。");
      const query = parseSearchQuery(url.searchParams);
      const parsed = z.object({ competitionId: z.uuid(), format: z.enum(["csv", "xlsx"]), status: z.enum(["draft", "submitted", "approved", "rejected", "withdrawn", "cancelled"]).optional() }).safeParse({
        competitionId: searchParameter(url.searchParams, "competitionId"),
        format: (searchParameter(url.searchParams, "format") ?? "csv").toLowerCase(),
        status: searchParameter(url.searchParams, "status") ?? undefined,
      });
      if (!parsed.success) return jsonWithPrivateNoStore({ message: "请选择单个比赛，格式须为 csv 或 xlsx。" }, { status: 400 });
      const { competitionId, format } = parsed.data;
      const grant = assertCanExportRegistrationPII(sessionUser, competitionId);
      audit.grantId = grant.id;
      const applications = await listApplicationsForExport({ competitionId, keyword: query.q || undefined, mode: query.mode, status: parsed.data.status,
        allowedCompetitionIds: getRegistrationDataScope(sessionUser).allowedCompetitionIds });
      audit.rowCount = applications.length;

      const teamRows = await listRegistrationTeamMembersForExport(
        applications.map((item) => item.id),
      );
      const teamRowsByApplicationId = new Map<string, typeof teamRows>();

      for (const row of teamRows) {
        const current = teamRowsByApplicationId.get(row.applicationId) ?? [];
        current.push(row);
        teamRowsByApplicationId.set(row.applicationId, current);
      }

      const maxNonLeaderMemberCount = applications.reduce((maxCount, item) => {
        const memberCount = listNonLeaderMembers(
          teamRowsByApplicationId.get(item.id) ?? [],
        ).length;
        return Math.max(maxCount, memberCount);
      }, 0);

      const maxAdvisorCount = applications.reduce((maxCount, item) => {
        const advisorCount = listAdvisorMembers(
          teamRowsByApplicationId.get(item.id) ?? [],
        ).length;
        return Math.max(maxCount, advisorCount);
      }, 0);

      const summaryRows: Array<Record<string, string>> = applications.map(
        (item) => {
          const row: Record<string, string> = {
            比赛名称: item.competitionTitle,
            子赛道: item.selectedSubTrack ?? "",
            "团队名称/队长":
              teamRowsByApplicationId.get(item.id)?.[0]?.teamNameOrLeader ??
              item.applicantName,
            学号: item.studentNo ?? "",
            申请人: item.applicantName,
            学院: item.college,
            专业: item.major,
            年级: item.grade,
            手机号: item.phone ?? "",
            邮箱: item.email ?? "",
          };

          const nonLeaderMembers = listNonLeaderMembers(
            teamRowsByApplicationId.get(item.id) ?? [],
          );

          for (
            let index = 0;
            index < maxNonLeaderMemberCount;
            index += 1
          ) {
            const member = nonLeaderMembers[index];
            const label = `队员${index + 1}`;

            row[`${label}姓名`] = member?.name ?? "";
            row[`${label}学号`] = member?.studentNo ?? "";
            row[`${label}学院`] = member?.college ?? "";
            row[`${label}专业`] = member?.major ?? "";
            row[`${label}年级`] = member?.grade ?? "";
            row[`${label}手机号`] = member?.phone ?? "";
            row[`${label}邮箱`] = member?.email ?? "";
          }

          const advisorMembers = listAdvisorMembers(
            teamRowsByApplicationId.get(item.id) ?? [],
          );
          for (let i = 0; i < maxAdvisorCount; i += 1) {
            const advisor = advisorMembers[i];
            const label = maxAdvisorCount > 1 ? `指导教师${i + 1}` : "指导教师";
            row[`${label}姓名`] = advisor?.name ?? "";
            row[`${label}学院`] = advisor?.college ?? "";
            row[`${label}专业`] = advisor?.major ?? "";
            row[`${label}手机号`] = advisor?.phone ?? "";
            row[`${label}邮箱`] = advisor?.email ?? "";
          }

          return row;
        },
      );

      if (format === "xlsx") {
        const xlsxRows = summaryRows.map((row) =>
          Object.fromEntries(
            Object.entries(row).map(([key, value]) => [
              key,
              neutralizeSpreadsheetCell(value),
            ]),
          ),
        );
        const workbook = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(
          workbook,
          XLSX.utils.json_to_sheet(xlsxRows),
          "报名名单",
        );

        const binary = XLSX.write(workbook, {
          bookType: "xlsx",
          type: "buffer",
        });

        return new NextResponse(
          binary,
          withPrivateNoStoreHeaders({
            status: 200,
            headers: {
              "Content-Type":
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "Content-Disposition":
                "attachment; filename=applications.xlsx",
            },
          }),
        );
      }

      const headers = [
        "比赛名称",
        "子赛道",
        "团队名称/队长",
        "学号",
        "申请人",
        "学院",
        "专业",
        "年级",
        "手机号",
        "邮箱",
      ];

      for (let i = 0; i < maxAdvisorCount; i += 1) {
        const label = maxAdvisorCount > 1 ? `指导教师${i + 1}` : "指导教师";
        headers.push(
          `${label}姓名`,
          `${label}学院`,
          `${label}专业`,
          `${label}手机号`,
          `${label}邮箱`,
        );
      }

      for (let index = 0; index < maxNonLeaderMemberCount; index += 1) {
        const label = `队员${index + 1}`;
        headers.push(
          `${label}姓名`,
          `${label}学号`,
          `${label}学院`,
          `${label}专业`,
          `${label}年级`,
          `${label}手机号`,
          `${label}邮箱`,
        );
      }

      const csvRows = summaryRows.map((row) =>
        headers.map((header) => row[header] ?? ""),
      );
      const csv = [
        headers.map(csvEscape).join(","),
        ...csvRows.map((row) =>
          row.map((cell) => csvEscape(cell)).join(","),
        ),
      ].join("\n");

      return new NextResponse(
        `\uFEFF${csv}`,
        withPrivateNoStoreHeaders({
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": "attachment; filename=applications.csv",
          },
        }),
      );
    },
  );
}

async function persistExportOutcome(request: Request, requestId: string, actorId: string | null,
  audit: { grantId: string | null; rowCount: number }, response: Response) {
  const params = new URL(request.url).searchParams;
  const competition = z.uuid().safeParse(params.get("competitionId")?.trim());
  const format = z.enum(["csv", "xlsx"]).safeParse((params.get("format") ?? "csv").toLowerCase());
  await getDb().insert(eventLogs).values({
    userId: actorId,
    eventType: response.ok ? "admin.applications.exported" : "admin.applications.export_denied",
    targetType: "competition", targetId: competition.success ? competition.data : null,
    sourcePage: "/api/admin/applications/export",
    metadataJson: { requestId, actorId, grantId: audit.grantId,
      competitionId: competition.success ? competition.data : null, format: format.success ? format.data : null,
      rowCount: response.ok ? audit.rowCount : 0, policyVersion: REGISTRATION_DATA_POLICY_VERSION,
      outcome: response.ok ? "allowed" : "denied", status: response.status, reason: response.ok ? "authorized" : `http_${response.status}` },
  });
}

/** Persist exactly one outcome before releasing any export bytes. Audit failure fails closed. */
export async function GET(request: Request) {
  const requestId = randomUUID();
  const audit = { grantId: null as string | null, rowCount: 0 };
  try {
    const actor = await getSessionUser({ requireCurrentAuthorization: true });
    const response = await exportResponse(request, audit);
    await persistExportOutcome(request, requestId, actor.id ?? null, audit, response);
    response.headers.set("X-Request-Id", requestId);
    return response;
  } catch (error) {
    await reportApiError(error, { scope: "api:admin:applications:export", request, statusCode: 503 });
    return jsonWithPrivateNoStore({ message: "授权或导出审计服务暂不可用，请稍后重试。" }, { status: 503, headers: { "X-Request-Id": requestId } });
  }
}
