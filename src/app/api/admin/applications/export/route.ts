import { NextResponse } from "next/server";
import * as XLSX from "xlsx";

import {
  canAccessDashboard,
  hasGlobalDashboardScope,
} from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { reportEvent } from "@/lib/server/observability";
import {
  listApplicationsWithFilters,
  listRegistrationAuditLogsByApplicationIds,
} from "@/server/repositories/application-repository";

const MAX_EXPORT_ROWS = 500;

function csvEscape(value: string) {
  const escaped = value.replace(/"/g, "\"\"");
  return `"${escaped}"`;
}

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "csv").toLowerCase();
  const competitionId = url.searchParams.get("competitionId")?.trim() || undefined;

  if (!competitionId) {
    return NextResponse.json(
      { message: "请先选择单个比赛，再导出报名数据。" },
      { status: 400 },
    );
  }

  if (
    !hasGlobalDashboardScope(sessionUser) &&
    !sessionUser.scopedCompetitionIds.includes(competitionId)
  ) {
    return NextResponse.json({ message: "无权导出该比赛数据" }, { status: 403 });
  }

  const applications = await listApplicationsWithFilters({
    competitionId,
    allowedCompetitionIds:
      hasGlobalDashboardScope(sessionUser)
        ? undefined
        : sessionUser.scopedCompetitionIds,
  });

  if (applications.length > MAX_EXPORT_ROWS) {
    return NextResponse.json(
      {
        message: `当前最多允许导出 ${MAX_EXPORT_ROWS} 条记录，请缩小筛选范围后重试。`,
      },
      { status: 413 },
    );
  }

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
      scope: hasGlobalDashboardScope(sessionUser) ? "global_admin" : "scoped_admin",
    },
  });

  const headers = [
    "报名编号",
    "比赛名称",
    "申请人",
    "学院",
    "专业",
    "年级",
    "报名模式",
    "状态",
    "提交时间",
    "审核人",
    "审核意见",
  ];
  const rows = applications.map((item) => [
    item.id,
    item.competitionTitle,
    item.applicantName,
    item.college,
    item.major,
    item.grade,
    item.mode,
    item.status,
    item.submittedAt,
    item.reviewer,
    item.note,
  ]);

  if (format === "xlsx") {
    const workbook = XLSX.utils.book_new();
    const summaryRows = applications.map((item) => ({
      报名编号: item.id,
      比赛名称: item.competitionTitle,
      申请人: item.applicantName,
      学院: item.college,
      专业: item.major,
      年级: item.grade,
      报名模式: item.mode,
      状态: item.status,
      提交时间: item.submittedAt,
      审核人: item.reviewer,
      审核意见: item.note,
    }));

    const logs = await listRegistrationAuditLogsByApplicationIds(
      applications.map((item) => item.id),
    );
    const logRows = logs.map((item) => ({
      报名编号: item.applicationId,
      原状态: item.fromStatus,
      新状态: item.toStatus,
      动作: item.action,
      操作人: item.operatorName,
      备注: item.comment,
      时间: item.createdAt,
    }));

    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(summaryRows),
      "报名汇总",
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(logRows),
      "审核日志",
    );

    const binary = XLSX.write(workbook, {
      bookType: "xlsx",
      type: "buffer",
    });

    return new NextResponse(binary, {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": "attachment; filename=applications.xlsx",
      },
    });
  }

  const csv = [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map((cell) => csvEscape(cell)).join(",")),
  ].join("\n");

  return new NextResponse(`\uFEFF${csv}`, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=applications.csv",
    },
  });
}
