import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { withApiGuard } from "@/lib/security/api-guard";
import { deleteIpWhitelistEntry } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:security:ip-whitelist:delete",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      rateLimit: {
        namespace: "api:admin:security:ip-whitelist:delete",
        limit: 10,
        windowMs: 60_000,
        message: "删除 IP 白名单过于频繁，请稍后再试。",
      },
      permission(sessionUser) {
        if (!canManageSecurityCenter(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          return NextResponse.json({ message: "参数不合法" }, { status: 400 });
        }
        return NextResponse.json({ message: "删除 IP 白名单失败" }, { status: 500 });
      },
    },
    async ({ sessionUser }) => {
      const params = paramsSchema.parse(await context.params);
      const deleted = await deleteIpWhitelistEntry(params.id, sessionUser);
      if (!deleted) {
        return NextResponse.json({ message: "白名单条目不存在" }, { status: 404 });
      }
      return NextResponse.json({ deleted: true });
    },
  );
}
