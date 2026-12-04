import { RateLimitExceededError } from "@/lib/security/rate-limit";
// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { z } from "zod";
import { competitionStatusValues } from "@/lib/competition-status";
import { publicCompetitionFilterStatuses } from "@/lib/competition-status";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { SearchServiceError, isSearchTimeout, isPublicRegexEnabled, enforcePublicRegexRate } from "@/lib/server/search-sql";
import { searchPublicCompetitions } from "@/server/repositories/competition-repository";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { countPublicCompetitions, listPublicCompetitionSummaries, listPublicCompetitionYears } from "@/server/repositories/competition-repository";

const querySchema = z.object({
  keyword: z.string().trim().max(120).optional(),
  status: z.enum(competitionStatusValues).optional(),
  year: z.coerce.number().int().min(1900).max(9999).optional(),
  sort: z.enum(["recent", "registration"]).default("recent"),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (searchParameter(params, "search") === "1") {
      const query = parseSearchQuery(params, { allowRegex: isPublicRegexEnabled() });
      const status = searchParameter(params, "status");
      const year = searchParameter(params, "year");
      const defaultYear = searchParameter(params, "defaultYear");
      if ([...params.keys()].some(key => !["search", "q", "keyword", "mode", "page", "pageSize", "status", "year", "defaultYear"].includes(key)) ||
        (defaultYear !== null && defaultYear !== "latest") ||
        (status !== null && !publicCompetitionFilterStatuses.includes(status as typeof publicCompetitionFilterStatuses[number])) ||
        (year !== null && (!/^[0-9]{4}$/.test(year) || Number(year) < 1900))) {
        throw new SearchQueryError("INVALID_QUERY", "无效的比赛筛选参数。");
      }
      await enforcePublicRegexRate(request, query);
      const result = await searchPublicCompetitions(query, {
        ...(year !== null ? { year: Number(year) } : {}),
        ...(defaultYear === "latest" ? { defaultYear } : {}),
        ...(status !== null ? { status: status as typeof publicCompetitionFilterStatuses[number] } : {}),
      });
      await reportEvent({ eventType: "view_competition_list", targetType: "competition_list", sourcePage: "/api/competitions",
        metadata: { count: result.items.length, mode: query.mode, queryLength: query.q.length } });
      return jsonWithPrivateNoStore({ ...result, searchCapabilities: { regex: isPublicRegexEnabled() }, competitions: result.items.map(hit => hit.item) });
    }
    const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) {
      return jsonWithPrivateNoStore({ message: "无效的比赛列表参数。", code: "INVALID_REQUEST" }, { status: 400 });
    }
    const query = parsed.data;
    const [competitions, total, years] = await getCachedPublicPortalResource("competitions", query, () => Promise.all([
      listPublicCompetitionSummaries(query), countPublicCompetitions(query), listPublicCompetitionYears(),
    ]));

    await reportEvent({
      eventType: "view_competition_list",
      targetType: "competition_list",
      sourcePage: "/api/competitions",
      referrer: request.headers.get("referer"),
      metadata: {
        count: competitions.length,
      },
    });

    return jsonWithPrivateNoStore({
      competitions, total, years, searchCapabilities: { regex: isPublicRegexEnabled() }, limit: query.limit, offset: query.offset,
    });
  } catch (error) {
    if (error instanceof RateLimitExceededError) return jsonWithPrivateNoStore({ code: "RATE_LIMITED", message: error.message }, { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
    if (error instanceof SearchQueryError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: 400 });
    if (error instanceof SearchServiceError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: 503 });
    if (isSearchTimeout(error)) return jsonWithPrivateNoStore({ code: "SEARCH_TIMEOUT", message: "搜索超时，请缩小条件后重试。" }, { status: 503 });
    await reportApiError(error, {
      scope: "api:competitions:list",
      request,
      statusCode: 500,
    });
    return jsonWithPrivateNoStore(
      { message: "加载比赛列表失败，请稍后重试。" },
      { status: 500 },
    );
  }
}

