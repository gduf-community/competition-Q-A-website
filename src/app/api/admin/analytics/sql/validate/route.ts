import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import type { SqlConsoleQueryDraft } from "@/lib/admin/sql-console-types";
import { validateSqlConsoleQuery } from "@/server/services/admin-sql-console";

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
    const validation = await validateSqlConsoleQuery(sessionUser, queryDraft);

    await reportEvent({
      userId: sessionUser.id,
      eventType: "validate_admin_sql_query",
      targetType: "admin_page",
      targetId: queryDraft.from ?? "unknown",
      sourcePage: "/api/admin/analytics/sql/validate",
      metadata: {
        valid: validation.valid,
        role: sessionUser.role,
      },
    });

    return jsonWithPrivateNoStore(validation, {
      status: validation.valid ? 200 : 400,
    });
  } catch (error) {
    await reportApiError(error, {
      scope: "api:admin:analytics:sql:validate",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "SQL 校验失败，请检查查询条件后重试。" },
      { status: 500 },
    );
  }
}
