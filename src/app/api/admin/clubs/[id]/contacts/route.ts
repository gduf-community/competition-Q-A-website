import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  getClubById,
  getClubContacts,
  upsertClubContacts,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { upsertContactsSchema } from "@/lib/validation/club-content-schema";

function onClubError(error: unknown, fallbackMessage: string) {
  const status = mapClubErrorToStatus(error);
  if (status) {
    return NextResponse.json({ message: (error as Error).message }, { status });
  }
  if (isMissingRelationError(error)) {
    return NextResponse.json(
      { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
      { status: 503 },
    );
  }
  return NextResponse.json({ message: fallbackMessage }, { status: 500 });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:contacts:list",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: (error) => onClubError(error, "获取联系方式失败。"),
    },
    async () => {
      const club = await getClubById(id);
      if (!club) throw new ClubNotFoundError("社团不存在。");
      const contacts = await getClubContacts(id);
      return NextResponse.json({ data: contacts });
    },
  );
}

/** 全量覆盖式更新：请求体为完整的联系方式数组。 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:contacts:update",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:contacts:update",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: (error) => onClubError(error, "更新联系方式失败。"),
    },
    async ({ request: guardedRequest }) => {
      const club = await getClubById(id);
      if (!club) throw new ClubNotFoundError("社团不存在。");

      const rawBody = await guardedRequest.json();
      const body = upsertContactsSchema.parse(rawBody);

      await upsertClubContacts(
        id,
        body.map((contact) => ({
          contactType: contact.contactType,
          label: sanitizeOptionalText(contact.label, {
            allowNewline: false,
            emptyToNull: true,
          }),
          value: sanitizePlainText(contact.value, { allowNewline: false }),
          displayOrder: contact.displayOrder,
        })),
      );

      const contacts = await getClubContacts(id);
      return NextResponse.json({ data: contacts });
    },
  );
}
