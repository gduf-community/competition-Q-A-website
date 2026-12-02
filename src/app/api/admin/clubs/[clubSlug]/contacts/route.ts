import { clubsData } from "@/lib/data/clubs";
import { withApiGuard } from "@/lib/security/api-guard";
import { resolveClientIp } from "@/lib/security/security-event";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import {
  getClubContacts,
  upsertClubContacts,
} from "@/server/repositories/club-repository";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { createClubErrorHandler, readBoundedJson } from "@/app/api/club-error-response";
import { upsertContactsSchema } from "@/lib/validation/club-content-schema";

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
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: createClubErrorHandler("获取联系方式失败。"),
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
      requireCurrentAuthorization: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:contacts:update",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: createClubErrorHandler("更新联系方式失败。"),
    },
    async ({ request: guardedRequest, sessionUser }) => {
      if (!clubsData.find((c) => c.id === clubSlug)) {
        throw new ClubNotFoundError("社团不存在。");
      }

      const rawBody = await readBoundedJson(guardedRequest);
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
        {
          operatorId: sessionUser.id!,
          ipAddress: resolveClientIp(guardedRequest) ?? null,
          userAgent: guardedRequest.headers.get("user-agent"),
          operatorName: sessionUser.name ?? null,
        },
      );

      const contacts = await getClubContacts(clubSlug);
      return jsonWithPrivateNoStore({ data: contacts });
    },
  );
}

