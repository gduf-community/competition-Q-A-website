import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import { createClub, listAllClubs } from "@/server/repositories/club-repository";
import { mapClubErrorToStatus } from "@/server/errors/club-errors";
import { createClubSchema } from "@/lib/validation/club-content-schema";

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

export async function GET(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:list",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      onError: (error) => onClubError(error, "获取社团列表失败。"),
    },
    async () => {
      const clubList = await listAllClubs();
      return NextResponse.json({ data: clubList });
    },
  );
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:create",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:create",
        limit: 10,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError: (error) => onClubError(error, "创建社团失败。"),
    },
    async ({ request: guardedRequest }) => {
      const rawBody = await guardedRequest.json();
      const body = createClubSchema.parse(rawBody);

      const club = await createClub({
        slug: body.slug,
        name: sanitizePlainText(body.name, { allowNewline: false }),
        shortName: sanitizeOptionalText(body.shortName, {
          allowNewline: false,
          emptyToNull: true,
        }),
        slogan: sanitizeOptionalText(body.slogan, {
          allowNewline: false,
          emptyToNull: true,
        }),
        description: body.description ?? "",
        coverImage: body.coverImage ?? null,
        themeColor: body.themeColor ?? null,
        logoUrl: body.logoUrl ?? null,
        focusAreas: body.focusAreas,
        joinGuide: sanitizeOptionalText(body.joinGuide, {
          emptyToNull: true,
        }),
        isActive: body.isActive,
        displayOrder: body.displayOrder,
      });

      return NextResponse.json({ data: club }, { status: 201 });
    },
  );
}
