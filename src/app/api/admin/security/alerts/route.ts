import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { listSecurityAlerts } from "@/server/repositories/security-repository";
import { runSecurityRuleEngine } from "@/server/services/security-rule-engine";

const querySchema = z.object({
  alertType: z.string().trim().min(1).max(120).optional(),
  severity: z.string().trim().min(1).max(16).optional(),
  status: z.enum(["new", "ack", "resolved", "ignored"]).optional(),
  targetType: z.string().trim().min(1).max(64).optional(),
  targetValue: z.string().trim().min(1).max(255).optional(),
  ruleId: z.string().trim().min(1).max(120).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    await runSecurityRuleEngine();

    const url = new URL(request.url);
    const parsed = querySchema.parse({
      alertType: url.searchParams.get("alert_type")?.trim() || undefined,
      severity: url.searchParams.get("severity")?.trim() || undefined,
      status: url.searchParams.get("status")?.trim() || undefined,
      targetType: url.searchParams.get("target_type")?.trim() || undefined,
      targetValue: url.searchParams.get("target_value")?.trim() || undefined,
      ruleId: url.searchParams.get("rule_id")?.trim() || undefined,
      from: url.searchParams.get("from")?.trim() || undefined,
      to: url.searchParams.get("to")?.trim() || undefined,
      page: url.searchParams.get("page")?.trim() || undefined,
      pageSize: url.searchParams.get("page_size")?.trim() || undefined,
    });

    const payload = await listSecurityAlerts({
      alertType: parsed.alertType,
      severity: parsed.severity,
      status: parsed.status,
      targetType: parsed.targetType,
      targetValue: parsed.targetValue,
      ruleId: parsed.ruleId,
      from: parsed.from ? new Date(parsed.from) : undefined,
      to: parsed.to ? new Date(parsed.to) : undefined,
      page: parsed.page,
      pageSize: parsed.pageSize,
    });

    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "查询参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/alerts] failed:", error);
    return NextResponse.json({ message: "读取告警失败" }, { status: 500 });
  }
}
