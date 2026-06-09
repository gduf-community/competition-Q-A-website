import { NextResponse } from "next/server";
import { z } from "zod";

import { canAccessDashboard, canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import {
  getAccessPolicy,
  updateAccessPolicy,
} from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  config: z
    .object({
      allowProvinces: z.array(z.string().trim().min(1).max(64)).optional(),
      allowWhitelist: z.boolean().optional(),
      blockUnknownRegion: z.boolean().optional(),
      adminBypass: z.boolean().optional(),
      allowLocalhost: z.boolean().optional(),
    })
    .optional(),
});

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const policy = await getAccessPolicy();
    return NextResponse.json({ policy });
  } catch (error) {
    console.error("[admin/security/access-policy:get] failed:", error);
    return NextResponse.json({ message: "读取访问策略失败" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageSecurityCenter(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }

    const input = patchSchema.parse(await request.json());
    const policy = await updateAccessPolicy({
      enabled: input.enabled,
      config: input.config,
    });
    return NextResponse.json({ policy });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "请求参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/access-policy:patch] failed:", error);
    return NextResponse.json({ message: "更新访问策略失败" }, { status: 500 });
  }
}
