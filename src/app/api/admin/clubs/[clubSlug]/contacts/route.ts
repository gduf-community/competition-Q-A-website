import { NextResponse } from "next/server";

import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  getClubContacts,
  logContentOperation,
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
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:contacts:list",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: (error) => onClubError(error, "获取联系方式失败。"),
    },
    async () => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }
      const contacts = await getClubContacts(clubSlug);
      return jsonWithPrivateNoStore({ data: contacts });
    },
  );
}

/** 全量覆盖式更新：请求体为完整的联系方式数组。 */
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ clubSlug: string }> },
) {
  const { clubSlug } = await params;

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
    async ({ request: guardedRequest, sessionUser }) => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }

      const rawBody = await guardedRequest.json();
      const body = upsertContactsSchema.parse(rawBody);

      await upsertClubContacts(
        clubSlug,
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

      // 覆盖式更新此前未记录操作日志，补齐审计轨迹（操作人、IP、User-Agent）。
      await logContentOperation(
        null,
        sessionUser.id!,
        "contacts_update",
        null,
        null,
        `覆盖社团联系方式：club=${clubSlug} count=${body.length}`,
        resolveClientIp(guardedRequest) ?? undefined,
        guardedRequest.headers.get("user-agent") ?? undefined,
        sessionUser.name ?? undefined,
      );

      const contacts = await getClubContacts(clubSlug);
      return jsonWithPrivateNoStore({ data: contacts });
    },
  );
}
