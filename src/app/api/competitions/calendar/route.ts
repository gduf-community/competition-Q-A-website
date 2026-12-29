import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore as json } from "@/lib/security/response-headers";
import { listPublicCalendar } from "@/server/repositories/competition-repository";

function calendarMonth(request: Request) {
  const params = new URL(request.url).searchParams;
  const month = params.get("month") ?? "";
  return params.size === 1 && /^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(month) ? month : null;
}

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:competitions:calendar", redactErrorDetails: true,
    rateLimit: { namespace: "calendar:month", limit: 120, windowMs: 60_000 },
  }, async () => {
    const month = calendarMonth(request);
    if (!month) {
      return json({ code: "INVALID_REQUEST", message: "请选择有效月份。" }, { status: 400 });
    }
    return json({ events: await listPublicCalendar(month) });
  });
}
