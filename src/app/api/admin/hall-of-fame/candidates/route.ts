import { isSuperAdminRole } from "@/lib/auth/authorization";
import { hallOfFameCandidatesQuerySchema } from "@/lib/contracts/hall-of-fame";
import { withApiGuard } from "@/lib/security/api-guard";
import { searchHallOfFameCandidates } from "@/server/repositories/hall-of-fame-repository";

export function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:candidates",
    auth: true,
    requireCurrentAuthorization: true,
    redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user)) throw new Error("Forbidden.");
    },
    rateLimit: {
      namespace: "api:admin:hall-of-fame:candidates", limit: 30, windowMs: 60_000,
      requireDistributedInProduction: true,
    },
    onError() {
      return Response.json({ code: "UNAVAILABLE", message: "候选查询暂不可用。" }, { status: 503 });
    },
  }, async ({ request: guarded }) => {
    const params = new URL(guarded.url).searchParams;
    const parsed = hallOfFameCandidatesQuerySchema.safeParse(Object.fromEntries(params));
    if (!parsed.success || params.getAll("q").length !== 1 || /[\u0000-\u001f\u007f]/.test(parsed.data.q)) {
      return Response.json({ code: "INVALID_INPUT", message: "请输入 1–50 个有效姓名字符。" }, { status: 400 });
    }
    return Response.json({ users: await searchHallOfFameCandidates(parsed.data.q) });
  });
}
