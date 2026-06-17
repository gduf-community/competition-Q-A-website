import { NextResponse } from "next/server";

import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import {
  getSecurityActionById,
  listSecurityActionReceipts,
} from "@/server/repositories/security-repository";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const { id } = await context.params;
  const action = await getSecurityActionById(id);
  if (!action) {
    return NextResponse.json({ message: "动作不存在" }, { status: 404 });
  }
  const receipts = await listSecurityActionReceipts(id);
  return jsonWithPrivateNoStore({ action, receipts });
}
