import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listPublicCompetitionSummaries } from "@/server/repositories/competition-repository";

// Authenticated award form lookup: only a bounded id/title projection.
export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:competition-options", auth: true,
    rateLimit: { namespace: "api:me:competition-options", limit: 60, windowMs: 60_000 },
  }, async () => {
    const parsed = z.string().trim().max(120).safeParse(new URL(request.url).searchParams.get("keyword") ?? "");
    if (!parsed.success) return jsonWithPrivateNoStore({ code: "INVALID_REQUEST" }, { status: 400 });
    const rows = await listPublicCompetitionSummaries({ keyword: parsed.data, limit: 20 });
    return jsonWithPrivateNoStore({ competitions: rows.map(({ id, title }) => ({ id, title })) });
  });
}
