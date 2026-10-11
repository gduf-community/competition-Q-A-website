import { parseSearchQuery, searchParameter, SearchQueryError } from "@/lib/search";

import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listSecurityEvents } from "@/server/repositories/security-repository";

const querySchema = z.object({
  eventType: z.string().trim().min(1).max(120).optional(),
  severity: z.string().trim().min(1).max(16).optional(),
  source: z.string().trim().min(1).max(64).optional(),
  ip: z.string().trim().min(1).max(128).optional(),
  userId: z.string().trim().uuid().optional(),
  path: z.string().trim().min(1).max(255).optional(),
  status: z.coerce.number().int().min(100).max(599).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const pagination = new URLSearchParams();
    for (const [key, value] of url.searchParams) { searchParameter(url.searchParams, key); if (key === "page" || key === "page_size") pagination.set(key === "page_size" ? "pageSize" : key, value); }
    if (url.searchParams.has("mode") || url.searchParams.has("q") || url.searchParams.has("keyword")) throw new SearchQueryError("INVALID_QUERY", "此入口仅支持批准的安全事件筛选。");
    const pageQuery = parseSearchQuery(pagination, { maxPageSize: 200 });
    const parsed = querySchema.parse({
      eventType: url.searchParams.get("event_type")?.trim() || undefined,
      severity: url.searchParams.get("severity")?.trim() || undefined,
      source: url.searchParams.get("source")?.trim() || undefined,
      ip: url.searchParams.get("ip")?.trim() || undefined,
      userId: url.searchParams.get("user_id")?.trim() || undefined,
      path: url.searchParams.get("path")?.trim() || undefined,
      status: url.searchParams.get("status")?.trim() || undefined,
      from: url.searchParams.get("from")?.trim() || undefined,
      to: url.searchParams.get("to")?.trim() || undefined,
      page: pageQuery.page,
      pageSize: pageQuery.pageSize,
    });

    const payload = await listSecurityEvents({
      eventType: parsed.eventType,
      severity: parsed.severity,
      source: parsed.source,
      ip: parsed.ip,
      userId: parsed.userId,
      path: parsed.path,
      status: parsed.status,
      from: parsed.from ? new Date(parsed.from) : undefined,
      to: parsed.to ? new Date(parsed.to) : undefined,
      page: parsed.page,
      pageSize: parsed.pageSize,
    });

    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SearchQueryError) {
      return jsonWithPrivateNoStore({ message: "查询参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/events] failed:", error);
    return jsonWithPrivateNoStore({ message: "读取安全事件失败" }, { status: 500 });
  }
}
