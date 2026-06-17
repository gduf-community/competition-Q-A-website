import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { isDatabaseConfigured } from "@/lib/db/config";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { resolveClientIp } from "@/lib/security/security-event";
import { reportEvent } from "@/lib/server/observability";
import { search } from "@/lib/admin-search/search-service";
import type { SearchRequest } from "@/lib/admin-search/search-service";

function mapSearchError(error: unknown) {
  if (!(error instanceof Error)) {
    return { status: 500, message: "后台搜索失败，请稍后重试。" };
  }

  if (error.message === "Invalid search target.") {
    return { status: 400, message: "无效的搜索目标。" };
  }

  if (error.message === "Unsupported exact search mode for target.") {
    return { status: 400, message: "当前搜索目标不支持该精确搜索方式。" };
  }

  if (error.message === "Forbidden.") {
    return { status: 403, message: "无权执行该搜索操作。" };
  }

  if (error.message.startsWith("Sensitive fuzzy search requires at least ")) {
    return { status: 400, message: error.message };
  }

  return { status: 500, message: "后台搜索失败，请稍后重试。" };
}

export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:search",
      auth: true,
      rateLimit: {
        namespace: "api:admin:search",
        limit: 30,
        windowMs: 60_000,
        message: "搜索过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canAccessDashboard(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        const mapped = mapSearchError(error);
        return NextResponse.json({ message: mapped.message }, { status: mapped.status });
      },
    },
    async ({ sessionUser }) => {
      if (!isDatabaseConfigured()) {
        return NextResponse.json(
          { message: "数据库未配置，暂时无法使用后台搜索。" },
          { status: 503 },
        );
      }

      const url = new URL(request.url);
      const target = url.searchParams.get("target")?.trim();
      const keyword = url.searchParams.get("keyword")?.trim() || undefined;
      const status = url.searchParams.get("status")?.trim() || undefined;
      const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(url.searchParams.get("pageSize")) || 20));

      if (!target) {
        return NextResponse.json({ message: "缺少搜索目标 target。" }, { status: 400 });
      }

      const searchRequest: SearchRequest = {
        target,
        keyword,
        page,
        pageSize,
        filters: status ? { status } : undefined,
      };

      const result = await search(searchRequest, sessionUser, {
        ip: resolveClientIp(request) ?? undefined,
        userAgent: request.headers.get("user-agent") ?? undefined,
      });

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "admin.search.executed",
        targetType: "admin_search",
        targetId: target,
        sourcePage: "/api/admin/search",
        metadata: {
          role: sessionUser.role,
          page,
          pageSize,
          keywordType: result.keywordType,
          resultCount: result.pagination.total,
          hasKeyword: Boolean(keyword),
          filters: Object.keys(searchRequest.filters ?? {}),
        },
      });

      return jsonWithPrivateNoStore(result);
    },
  );
}
