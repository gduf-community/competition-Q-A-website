import { NextResponse } from "next/server";
import { z } from "zod";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { deleteIpWhitelistEntry } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!canManageSecurityCenter(sessionUser)) {
      return NextResponse.json({ message: "无权执行该操作" }, { status: 403 });
    }

    const params = paramsSchema.parse(await context.params);
    const deleted = await deleteIpWhitelistEntry(params.id);
    if (!deleted) {
      return NextResponse.json({ message: "白名单条目不存在" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) {
      return csrfResponse;
    }
    if (error instanceof z.ZodError) {
      return NextResponse.json({ message: "参数不合法" }, { status: 400 });
    }
    console.error("[admin/security/ip-whitelist:delete] failed:", error);
    return NextResponse.json({ message: "删除 IP 白名单失败" }, { status: 500 });
  }
}
