import { NextResponse } from "next/server";

import { withApiGuard } from "@/lib/security/api-guard";
import { isMissingRelationError } from "@/lib/db/errors";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertCanManageClubAdmins } from "@/server/permissions/club-permissions";
import { getClubById, updateClub } from "@/server/repositories/club-repository";
import { ClubNotFoundError, mapClubErrorToStatus } from "@/server/errors/club-errors";
import { updateClubSchema } from "@/lib/validation/club-content-schema";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  return withApiGuard(
    request,
    {
      scope: "api:admin:clubs:update",
      auth: true,
      permission: (sessionUser) => assertCanManageClubAdmins(sessionUser),
      rateLimit: {
        namespace: "api:admin:clubs:update",
        limit: 20,
        windowMs: 60_000,
        message: "操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const status = mapClubErrorToStatus(error);
        if (status) {
          return NextResponse.json(
            { message: (error as Error).message },
            { status },
          );
        }
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "社团功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }
        return NextResponse.json({ message: "更新社团失败。" }, { status: 500 });
      },
    },
    async ({ request: guardedRequest }) => {
      const existing = await getClubById(id);
      if (!existing) {
        throw new ClubNotFoundError("社团不存在。");
      }

      const rawBody = await guardedRequest.json();
      const body = updateClubSchema.parse(rawBody);

      const club = await updateClub(id, {
        name:
          body.name !== undefined
            ? sanitizePlainText(body.name, { allowNewline: false })
            : undefined,
        shortName:
          body.shortName !== undefined
            ? sanitizeOptionalText(body.shortName, {
                allowNewline: false,
                emptyToNull: true,
              })
            : undefined,
        slogan:
          body.slogan !== undefined
            ? sanitizeOptionalText(body.slogan, {
                allowNewline: false,
                emptyToNull: true,
              })
            : undefined,
        description: body.description,
        coverImage: body.coverImage,
        themeColor: body.themeColor,
        logoUrl: body.logoUrl,
        focusAreas: body.focusAreas,
        joinGuide:
          body.joinGuide !== undefined
            ? sanitizeOptionalText(body.joinGuide, { emptyToNull: true })
            : undefined,
        isActive: body.isActive,
        displayOrder: body.displayOrder,
      });

      return NextResponse.json({ data: club });
    },
  );
}
