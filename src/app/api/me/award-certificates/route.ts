import { NextResponse } from "next/server";
import { z } from "zod";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates } from "@/lib/db/schema";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import {
  addAwardMembers,
  listMyAwards,
} from "@/server/repositories/award-showcase-repository";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { saveAwardImageVariants } from "@/server/services/award-image-service";

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
const MAX_SIZE = 5 * 1024 * 1024;

const awardUploadSchema = z.object({
  competitionId: z.string().min(1, "请提供比赛 ID。"),
  awardLevel: z.string().trim().max(120).optional(),
});

function mapUploadError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { status: 400, message: "奖状参数不合法，请检查后重试。" };
  }

  if (error instanceof Error) {
    if (error.message === "AWARD_FILE_REQUIRED") {
      return { status: 400, message: "请选择奖状图片。" };
    }
    if (error.message === "AWARD_FILE_TYPE_INVALID") {
      return { status: 400, message: "仅支持 PNG、JPG、JPEG 或 WebP 格式的图片。" };
    }
    if (error.message === "AWARD_FILE_TOO_LARGE") {
      return { status: 400, message: "奖状图片不能超过 5MB。" };
    }
    if (error.message === "COMPETITION_NOT_FOUND") {
      return {
        status: 404,
        message: "比赛不存在，请确认比赛 ID 是否正确。",
      };
    }
  }

  return { status: 500, message: "奖状上传失败，请稍后重试。" };
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:create",
      auth: true,
      rateLimit: {
        namespace: "api:me:award-certificates:create",
        limit: 5,
        windowMs: 10 * 60 * 1000,
        message: "奖状上传过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapUploadError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      if (!isDatabaseConfigured()) {
        return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
      }

      const formData = await guardedRequest.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        throw new Error("AWARD_FILE_REQUIRED");
      }
      if (!ALLOWED_TYPES.includes(file.type)) {
        throw new Error("AWARD_FILE_TYPE_INVALID");
      }
      if (file.size > MAX_SIZE) {
        throw new Error("AWARD_FILE_TOO_LARGE");
      }

      const body = awardUploadSchema.parse({
        competitionId: String(formData.get("competitionId") ?? ""),
        awardLevel:
          typeof formData.get("awardLevel") === "string"
            ? formData.get("awardLevel")
            : undefined,
      });

      const competition = await getCompetitionById(body.competitionId);
      if (!competition) {
        throw new Error("COMPETITION_NOT_FOUND");
      }

      const variants = await saveAwardImageVariants({
        bytes: Buffer.from(await file.arrayBuffer()),
        competitionId: body.competitionId,
        fileName: file.name,
      });

      const db = getDb();
      const [row] = await db
        .insert(awardCertificates)
        .values({
          userId: sessionUser.id!,
          competitionId: body.competitionId,
          competitionTitle: competition.title,
          awardLevel:
            sanitizeOptionalText(body.awardLevel, {
              allowNewline: false,
              emptyToNull: true,
            }) ?? null,
          imageUrl: variants.imageUrl,
          imageThumbUrl: variants.imageThumbUrl,
          imageLargeUrl: variants.imageLargeUrl,
        })
        .returning({ id: awardCertificates.id });

      const memberIds = [
        ...new Set(
          formData
            .getAll("memberIds")
            .map((value) => String(value).trim())
            .filter(
              (value) =>
                value.length > 0 &&
                value !== sessionUser.id &&
                z.string().uuid().safeParse(value).success,
            ),
        ),
      ];
      // 获奖成员始终包含上传者本人；addAwardMembers 会连同 memberIds 一起
      // 写入 owner 成员行，因此即使没有协作成员也必须调用。
      await addAwardMembers(row.id, memberIds, sessionUser.id!);

      await reportEvent({
        userId: sessionUser.id!,
        eventType: "upload_award_certificate",
        targetType: "award_certificate",
        targetId: row.id,
        sourcePage: "/api/me/award-certificates",
        metadata: {
          competitionId: body.competitionId,
        },
      });

      return NextResponse.json({
        id: row.id,
        url: buildUploadPublicUrlFromKey(variants.imageUrl),
      });
    },
  );
}

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:me:award-certificates:list", auth: true }, async ({ sessionUser }) =>
    NextResponse.json({ awards: await listMyAwards(sessionUser.id!) }));
}
