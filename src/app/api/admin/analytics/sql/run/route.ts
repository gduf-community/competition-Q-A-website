import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import type { SqlConsoleQueryDraft } from "@/lib/admin/sql-console-types";
import { runSqlConsoleQuery } from "@/server/services/admin-sql-console";

export async function POST(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    const queryDraft = (await request.json()) as SqlConsoleQueryDraft;
    const result = await runSqlConsoleQuery(sessionUser, queryDraft);

    await reportEvent({
      userId: sessionUser.id,
      eventType: "run_admin_sql_query",
      targetType: "admin_page",
      targetId: queryDraft.from ?? "unknown",
      sourcePage: "/api/admin/analytics/sql/run",
      metadata: {
        role: sessionUser.role,
        rowCount: result.rowCount,
        truncated: result.truncated,
      },
    });

    return jsonWithPrivateNoStore(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "SQL 查询执行失败。";
    await reportApiError(error, {
      scope: "api:admin:analytics:sql:run",
      request,
      statusCode: 500,
    });
    return NextResponse.json({ message }, { status: 500 });
  }
}
