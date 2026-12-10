import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { readApplicationJson } from "@/lib/security/application-json";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { normalizeCidrInput } from "@/lib/security/ip-utils";
import { createSecurityAction } from "@/server/repositories/security-repository";
import {
  listIpWhitelistEntries,
} from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  ipCidr: z.string().trim().min(7).max(128),
  remark: z.string().trim().max(500).optional().nullable(),
  enabled: z.literal(true).optional(),
  expiresAt: z.string().datetime().optional().nullable(),
});

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const items = await listIpWhitelistEntries();
    return jsonWithPrivateNoStore({ items });
  } catch (error) {
    console.error("[admin/security/ip-whitelist:list] failed:", error);
    return NextResponse.json({ message: "读取 IP 白名单失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:ip-whitelist:create",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      rateLimit: {
        namespace: "api:admin:security:ip-whitelist:create",
        limit: 10,
        windowMs: 60_000,
        message: "新增 IP 白名单过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canManageSecurityCenter(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof z.ZodError || error instanceof SyntaxError) {
          return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
        }
        return NextResponse.json({ message: "提交放行申请失败" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const raw = await readApplicationJson(guardedRequest, "安全操作");
      if (raw instanceof Response) return raw;
      const input = createSchema.parse(raw);
      const target = normalizeCidrInput(input.ipCidr);
      const ttlSeconds = input.expiresAt ? Math.floor((new Date(input.expiresAt).getTime() - Date.now()) / 1000) : 86400;
      if (!target || ttlSeconds < 1 || ttlSeconds > 86400) return NextResponse.json({ message: "请提供合法 IP/CIDR，且有效期须在未来 24 小时以内。" }, { status: 400 });
      const action = await createSecurityAction({
        actionType: "allow_ip", targetType: "ip", targetValue: target,
        reason: input.remark || "管理员提交临时放行申请", ttlSeconds, createdBy: sessionUser.id!,
      });
      return NextResponse.json({ action, pendingApproval: true }, { status: 201 });
    },
  );
}
