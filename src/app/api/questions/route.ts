import { POST as command } from "./commands/route";

export async function POST(request: Request) {
  // Do not turn invalid JSON into a successful empty command.
  const raw = await request.text();
  let body: unknown;
  try { body = JSON.parse(raw); } catch { body = null; }
  const forwarded = new Request(request.url, { method: "POST", headers: request.headers,
    body: JSON.stringify({ ...(body && typeof body === "object" ? body : {}), operation: "ask" }) });
  const response = await command(forwarded);
  const value = await response.json();
  return Response.json(response.ok ? { question: value.result } : value, { status: response.status, headers: response.headers });
}

import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { listQuestionsByCompetition } from "@/server/repositories/question-repository";
import { searchPublicQuestions } from "@/server/repositories/question-repository";
import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";
import { SearchServiceError, isSearchTimeout, isPublicRegexEnabled, enforcePublicRegexRate } from "@/lib/server/search-sql";

const querySchema = z.object({ competitionId: z.string().min(1),
  page: z.coerce.number().int().min(1).max(10000).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) });

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:questions:list",
    onError(error) {
      if (error instanceof SearchQueryError) return Response.json({ code: error.code, message: error.message }, { status: 400 });
      if (error instanceof SearchServiceError) return Response.json({ code: error.code, message: error.message }, { status: 503 });
      if (isSearchTimeout(error)) return Response.json({ code: "SEARCH_TIMEOUT", message: "搜索超时，请缩小条件后重试。" }, { status: 503 });
      return error instanceof z.ZodError ? Response.json({ message: "筛选参数不合法。" }, { status: 400 }) : null;
    },
  }, async () => {
    const url = new URL(request.url);
    if (searchParameter(url.searchParams, "search") === "1") {
      const query = parseSearchQuery(url.searchParams, { allowRegex: isPublicRegexEnabled() });
      const competitionId = z.uuid().parse(searchParameter(url.searchParams, "competitionId"));
      const status = searchParameter(url.searchParams, "status");
      if ((status !== null && status !== "open" && status !== "closed") || [...url.searchParams.keys()].some(key => !["search", "q", "keyword", "mode", "page", "pageSize", "competitionId", "status"].includes(key))) {
        throw new SearchQueryError("INVALID_QUERY", "无效的问答筛选参数。");
      }
      await enforcePublicRegexRate(request, query);
      const result = await searchPublicQuestions(competitionId, query, status ?? undefined);
      if (!result) return Response.json({ message: "比赛不存在。" }, { status: 404 });
      return Response.json({ ...result, competitionId, filters: { ...(status ? { status } : {}) }, questions: result.items.map(hit => hit.item),
        page: query.page, pageSize: query.pageSize, hasMore: query.page * query.pageSize < result.total });
    }
    const query = querySchema.parse(Object.fromEntries(url.searchParams));
    const competition = await getCompetitionById(query.competitionId);
    if (!competition || ["draft", "archived"].includes(competition.status)) return Response.json({ message: "比赛不存在。" }, { status: 404 });
    const questions = await listQuestionsByCompetition(query.competitionId, { limit: query.pageSize + 1, offset: (query.page - 1) * query.pageSize });
    return Response.json({ questions: questions.slice(0, query.pageSize), page: query.page, pageSize: query.pageSize, hasMore: questions.length > query.pageSize });
  });
}
