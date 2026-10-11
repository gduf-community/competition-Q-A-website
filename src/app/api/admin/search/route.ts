import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { isDatabaseConfigured } from "@/lib/db/config";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { resolveClientIp } from "@/lib/security/security-event";
import { reportEvent } from "@/lib/server/observability";
import { search } from "@/lib/admin-search/search-service";
import type { SearchRequest } from "@/lib/admin-search/search-service";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { assertAllowedTarget } from "@/lib/admin-search/config";
import { isSearchTimeout } from "@/lib/server/search-sql";
import { z } from "zod";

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
      requireCurrentAuthorization: true,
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
        if (error instanceof SearchQueryError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: 400 });
        if (isSearchTimeout(error)) return jsonWithPrivateNoStore({ code: "SEARCH_TIMEOUT", message: "搜索超时，请稍后重试。" }, { status: 503 });
        const mapped = mapSearchError(error);
        return jsonWithPrivateNoStore({ message: mapped.message }, { status: mapped.status });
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
      const target = searchParameter(url.searchParams, "target")?.trim();
      const query = parseSearchQuery(url.searchParams, { maxPageSize: 200, preserveText: true });
      const { page, pageSize } = query;
      const keyword = query.q || undefined;

      if (!target) {
        return jsonWithPrivateNoStore({ message: "缺少搜索目标 target。" }, { status: 400 });
      }
      const config = assertAllowedTarget(target);
      const filters: Record<string, string> = {};
      for (const key of url.searchParams.keys()) {
        if (["target", "q", "keyword", "mode", "page", "pageSize"].includes(key)) continue;
        if (!config.filterableFields.includes(key)) throw new SearchQueryError("INVALID_QUERY", "无效的后台搜索字段。");
        const value = searchParameter(url.searchParams, key)!;
        const valid = key.endsWith("_id") ? z.uuid().safeParse(value).success
          : key === "status" ? ({ users: ["active", "pending_verification", "disabled"], questions: ["open", "closed", "hidden"], notices: ["draft", "published", "withdrawn"] }[target]?.includes(value) ?? false)
          : key === "priority" ? ["normal", "important", "critical"].includes(value) : value.length > 0 && value.length <= 256;
        if (!valid) throw new SearchQueryError("INVALID_QUERY", "无效的后台搜索筛选。");
        filters[key] = value;
      }

      const searchRequest: SearchRequest = {
        target,
        keyword,
        mode: query.mode,
        page,
        pageSize,
        filters,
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
