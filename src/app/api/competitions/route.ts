// Run policy, generation checks and audit on every request; cache only the public DTO loader.
export const dynamic = "force-dynamic";
import { getCachedPublicPortalResource } from "@/server/services/public-portal-service";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { z } from "zod";
import { competitionStatusValues } from "@/lib/competition-status";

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
      competitions, total, years, limit: query.limit, offset: query.offset,
    });
  } catch (error) {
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

