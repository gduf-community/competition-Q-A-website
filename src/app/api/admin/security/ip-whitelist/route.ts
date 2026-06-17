import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  createIpWhitelistEntry,
  listIpWhitelistEntries,
} from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  ipCidr: z.string().trim().min(7).max(128),
  remark: z.string().trim().max(500).optional().nullable(),
  enabled: z.boolean().optional(),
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
        if (error instanceof z.ZodError) {
          return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
        }
        const message = error instanceof Error ? error.message : "新增 IP 白名单失败";
        const status = message.includes("已存在") || message.includes("无效") ? 400 : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const input = createSchema.parse(await guardedRequest.json());
      const item = await createIpWhitelistEntry({
        ipCidr: input.ipCidr,
        remark: input.remark ?? null,
        enabled: input.enabled ?? true,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        createdBy: sessionUser.id ?? null,
      });
      return NextResponse.json({ item }, { status: 201 });
    },
  );
}
