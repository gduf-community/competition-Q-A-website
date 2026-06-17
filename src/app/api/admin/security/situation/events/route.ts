import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { maskIp } from "@/lib/security/ip-utils";
import {
  hydrateSituationGeoSnapshot,
  isGuangdongRegion,
} from "@/lib/security/situation-geo";
import { listSituationAccessLogs } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  ip: z.string().trim().min(1).max(64).optional(),
  riskLevel: z.enum(["low", "medium", "high", "critical"]).optional(),
  isBlocked: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  path: z.string().trim().min(1).max(255).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const url = new URL(request.url);
    const parsed = querySchema.parse({
      from: url.searchParams.get("from")?.trim() || undefined,
      to: url.searchParams.get("to")?.trim() || undefined,
      ip: url.searchParams.get("ip")?.trim() || undefined,
      riskLevel: url.searchParams.get("risk_level")?.trim() || undefined,
      isBlocked: url.searchParams.get("is_blocked")?.trim() || undefined,
      path: url.searchParams.get("path")?.trim() || undefined,
      page: url.searchParams.get("page")?.trim() || undefined,
      pageSize: url.searchParams.get("page_size")?.trim() || undefined,
    });

    const payload = await listSituationAccessLogs({
      from: parsed.from ? new Date(parsed.from) : undefined,
      to: parsed.to ? new Date(parsed.to) : undefined,
      ip: parsed.ip,
      riskLevel: parsed.riskLevel,
      isBlocked: parsed.isBlocked,
      path: parsed.path,
      page: parsed.page,
      pageSize: parsed.pageSize,
    });

    return jsonWithPrivateNoStore({
      ...payload,
      items: payload.items.map((item) => {
        const metadata = item.metadata ?? {};
        const geo = hydrateSituationGeoSnapshot({
          ip: item.ip,
          country: item.country,
          province: item.province,
          city: item.city,
          isp: item.isp,
          lng: typeof metadata.lng === "number" ? metadata.lng : null,
          lat: typeof metadata.lat === "number" ? metadata.lat : null,
        });

        return {
          id: item.id,
          ip: item.ip,
          maskedIp: maskIp(item.ip),
          country: geo.country,
          province: geo.province,
          city: geo.city,
          isp: geo.isp,
          path: item.path,
          method: item.method,
          isGuangdong: item.isGuangdong || isGuangdongRegion(geo),
          isWhitelisted: item.isWhitelisted,
          isBlocked: item.isBlocked,
          riskLevel: item.riskLevel,
          reason: item.reason,
          createdAt: item.createdAt,
        };
      }),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "查询参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/situation/events] failed:", error);
    return NextResponse.json({ message: "读取态势事件失败" }, { status: 500 });
  }
}
