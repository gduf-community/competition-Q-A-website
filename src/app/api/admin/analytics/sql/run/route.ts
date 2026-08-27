import { z } from "zod";

import { sqlConsoleQueryDraftSchema } from "@/lib/admin/sql-console-types";
import { canAccessDashboard } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { reportEvent } from "@/lib/server/observability";
import {
  runSqlConsoleQuery,
  validateSqlConsoleQuery,
} from "@/server/services/admin-sql-console";

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:analytics:sql:run",
      auth: true,
      permission(sessionUser) {
        if (!canAccessDashboard(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:analytics:sql:run",
        limit: 20,
        windowMs: 60_000,
        message: "SQL 查询执行过于频繁，请稍后再试。",
      },
      onError(error) {
        if (error instanceof z.ZodError || error instanceof SyntaxError) {
          return jsonWithPrivateNoStore(
            { message: "SQL 查询参数不合法。" },
            { status: 400 },
          );
        }
        return jsonWithPrivateNoStore(
          { message: "SQL 查询执行失败。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const queryDraft = sqlConsoleQueryDraftSchema.parse(
        await guardedRequest.json(),
      );
      const validation = await validateSqlConsoleQuery(sessionUser, queryDraft);
      if (!validation.valid) {
        return jsonWithPrivateNoStore(validation, { status: 400 });
      }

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
    },
  );
}
