import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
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
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  try {
    const policy = await getAccessPolicy();
    return jsonWithPrivateNoStore({ policy });
  } catch (error) {
    console.error("[admin/security/access-policy:get] failed:", error);
    return NextResponse.json({ message: "读取访问策略失败" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:access-policy:update",
      auth: true,
      rateLimit: {
        namespace: "api:admin:security:access-policy:update",
        limit: 10,
        windowMs: 60_000,
        message: "更新访问策略过于频繁，请稍后再试。",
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
        return NextResponse.json({ message: "更新访问策略失败" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest }) => {
      const input = patchSchema.parse(await guardedRequest.json());
      const policy = await updateAccessPolicy({
        enabled: input.enabled,
        config: input.config,
      });
      return NextResponse.json({ policy });
    },
  );
}
