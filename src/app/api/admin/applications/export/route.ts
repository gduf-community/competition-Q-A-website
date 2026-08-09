import { NextResponse } from "next/server";
import * as XLSX from "xlsx";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
} from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { neutralizeSpreadsheetCell } from "@/lib/security/spreadsheet";
import {
  jsonWithPrivateNoStore,
  withPrivateNoStoreHeaders,
} from "@/lib/security/response-headers";
import { reportEvent } from "@/lib/server/observability";
import {
  listApplicationsForExport,
  listRegistrationTeamMembersForExport,
} from "@/server/repositories/application-repository";

const MAX_EXPORT_ROWS = 500;
const FINAL_EXPORT_STATUSES = new Set(["submitted", "approved"]);

function csvEscape(value: string) {
  const escaped = neutralizeSpreadsheetCell(value).replace(/"/g, "\"\"");
  return `"${escaped}"`;
}

function normalizeExportKeyPart(value: string | null | undefined) {
  return value?.trim().toLowerCase() ?? "";
}

function buildApplicationExportIdentityKey(item: {
  competitionId: string;
  mode: string;
  selectedSubTrack: string | null;
  studentNo: string | null;
  applicantName: string;
}) {
  return [
    item.competitionId,
    item.mode,
    normalizeExportKeyPart(item.selectedSubTrack),
    normalizeExportKeyPart(item.studentNo),
    normalizeExportKeyPart(item.applicantName),
  ].join("::");
}

function dedupeApplicationsByFinalResult<
  T extends {
    competitionId: string;
    mode: string;
    selectedSubTrack: string | null;
    studentNo: string | null;
    applicantName: string;
    status: string;
  },
>(applications: T[]) {
  const seen = new Set<string>();
  const deduped: T[] = [];

  for (const item of applications) {
    const key = buildApplicationExportIdentityKey(item);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    if (FINAL_EXPORT_STATUSES.has(item.status)) {
      deduped.push(item);
    }
  }

  return deduped;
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

export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:applications:export",
      auth: true,
      rateLimit: {
        namespace: "api:admin:applications:export",
        limit: 10,
        windowMs: 60_000,
        message: "导出报名数据过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canAccessDashboard(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof Error && error.message === "Forbidden.") {
          return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
        }

        return jsonWithPrivateNoStore(
          { message: "导出报名数据失败，请稍后重试。" },
          { status: 500 },
        );
      },
    },
    async ({ sessionUser }) => {
      const url = new URL(request.url);
      const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
      const competitionId =
        url.searchParams.get("competitionId")?.trim() || undefined;

      if (!competitionId) {
        return jsonWithPrivateNoStore(
          { message: "请先选择单个比赛，再导出报名数据。" },
          { status: 400 },
        );
      }

      if (
        !hasGlobalDashboardScope(sessionUser) &&
        !sessionUser.scopedCompetitionIds.includes(competitionId)
      ) {
        return jsonWithPrivateNoStore(
          { message: "无权导出该比赛数据。" },
          { status: 403 },
        );
      }

      const allApplications = await listApplicationsForExport({
        competitionId,
        allowedCompetitionIds: hasGlobalDashboardScope(sessionUser)
          ? undefined
          : sessionUser.scopedCompetitionIds,
      });

      const applications = dedupeApplicationsByFinalResult(allApplications);

      if (applications.length > MAX_EXPORT_ROWS) {
        return jsonWithPrivateNoStore(
          {
            message: `当前最多允许导出 ${MAX_EXPORT_ROWS} 条记录，请缩小筛选范围后重试。`,
          },
          { status: 413 },
        );
      }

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

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "admin.applications.exported",
        targetType: "competition",
        targetId: competitionId,
        sourcePage: "/api/admin/applications/export",
        referrer: request.headers.get("referer"),
        metadata: {
          format,
          rowCount: applications.length,
          scope: hasGlobalDashboardScope(sessionUser)
            ? "global_admin"
            : "scoped_admin",
        },
      });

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
