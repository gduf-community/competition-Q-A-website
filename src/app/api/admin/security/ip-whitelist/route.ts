import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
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
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const items = await listIpWhitelistEntries();
    return NextResponse.json({ items });
  } catch (error) {
    console.error("[admin/security/ip-whitelist:list] failed:", error);
    return NextResponse.json({ message: "读取 IP 白名单失败" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageSecurityCenter(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }

    const input = createSchema.parse(await request.json());
    const item = await createIpWhitelistEntry({
      ipCidr: input.ipCidr,
      remark: input.remark ?? null,
      enabled: input.enabled ?? true,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      createdBy: sessionUser.id ?? null,
    });
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "新增 IP 白名单失败";
    const status = message.includes("已存在") || message.includes("无效") ? 400 : 500;
    return NextResponse.json({ message }, { status });
  }
}
