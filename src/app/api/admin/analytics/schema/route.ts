import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import { getSqlConsoleSchema } from "@/server/services/admin-sql-console";

export async function GET(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }
    if (!canAccessDashboard(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    await reportEvent({
      userId: sessionUser.id,
      eventType: "view_admin_sql_schema",
      targetType: "admin_page",
      targetId: "analytics_sql_console",
      sourcePage: "/api/admin/analytics/schema",
      metadata: {
        role: sessionUser.role,
      },
    });

    const payload = await getSqlConsoleSchema(sessionUser);
    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    await reportApiError(error, {
      scope: "api:admin:analytics:schema",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "加载 SQL 查询台白名单失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
