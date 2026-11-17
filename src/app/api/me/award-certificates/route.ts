import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AWARD_LEVEL_MAX_LENGTH,
  AWARD_LEVEL_TEXT_MAX_LENGTH,
  MAX_AWARD_YEAR,
  MIN_AWARD_YEAR,
} from "@/lib/contracts/profiles";

import { isDatabaseConfigured } from "@/lib/db/config";
import { isMissingRelationError } from "@/lib/db/errors";
import { reportEvent } from "@/lib/server/observability";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import {
  createAwardWithMembers,
  listMyAwards,
} from "@/server/repositories/award-showcase-repository";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { deleteAwardImageVariants, saveAwardImageVariants } from "@/server/services/award-image-service";

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp"];
const MAX_SIZE = 5 * 1024 * 1024;
const MAX_MEMBERS = 20;

const AWARD_SCOPES = ["亚洲级", "世界级", "国家级", "省级", "校级", "其他"] as const;
async function readAwardFormData(request: Request) {
  if (!request.body) throw new Error("AWARD_FILE_REQUIRED");
  let bytes = 0;
  const limit = MAX_SIZE + 64 * 1024;
  const body = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > limit) throw new Error("AWARD_REQUEST_TOO_LARGE");
      controller.enqueue(chunk);
    },
  }));
  try { return await new Response(body, { headers: { "content-type": request.headers.get("content-type") ?? "" } }).formData(); }
  catch (error) { if (bytes > limit) throw new Error("AWARD_REQUEST_TOO_LARGE"); throw error; }
}

const awardUploadSchema = z.object({
  competitionId: z.string().min(1, "请提供比赛 ID。"),
  awardScope: z.enum(AWARD_SCOPES),
  awardLevel: z.string().trim().min(1).max(AWARD_LEVEL_MAX_LENGTH),
  awardYear: z.number().int().min(MIN_AWARD_YEAR).max(MAX_AWARD_YEAR),
  awardLevelText: z.string().optional(),
});

function mapUploadError(error: unknown) {
  if (error instanceof Error && error.message === "AWARD_REQUEST_TOO_LARGE") return { status: 413, message: "奖状请求正文超出限额。" };
  if (error instanceof z.ZodError) {
    return { status: 400, message: "奖状参数不合法，请检查后重试。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。",
    };
  }

  if (error instanceof Error) {
    if (error.message === "AWARD_LEVEL_REQUIRED") {
      return { status: 400, message: "请选择获奖等级。" };
    }
    if (error.message === "AWARD_SCOPE_REQUIRED") {
      return { status: 400, message: "请选择范围。" };
    }
    if (error.message === "AWARD_YEAR_REQUIRED") {
      return { status: 400, message: "请选择获奖年份。" };
    }
    if (error.message === "AWARD_YEAR_INVALID") {
      return { status: 400, message: "获奖年份不合法。" };
    }
    if (error.message === "AWARD_LEVEL_TEXT_TOO_LONG") {
      return { status: 400, message: `显示奖项等级不能超过 ${AWARD_LEVEL_TEXT_MAX_LENGTH} 字符。` };
    }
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
    if (error.message.includes("成员账号") || error.message.includes("不能超过") || error.message.includes("成员参数")) {
      return { status: 400, message: error.message };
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
      requireCurrentAuthorization: true,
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

      const formData = await readAwardFormData(guardedRequest);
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

      const awardScopeRaw = formData.get("awardScope");
      const awardScope =
        typeof awardScopeRaw === "string" ? awardScopeRaw.trim() : "";
      if (!awardScope) {
        throw new Error("AWARD_SCOPE_REQUIRED");
      }

      const awardLevelRaw = formData.get("awardLevel");
      // Same text contract as the optional display label: strip control characters
      // and HTML brackets before validating emptiness and length.
      const awardLevel =
        typeof awardLevelRaw === "string"
          ? sanitizeOptionalText(awardLevelRaw, {
              allowNewline: false,
              emptyToNull: true,
            }) ?? ""
          : "";
      if (!awardLevel) {
        throw new Error("AWARD_LEVEL_REQUIRED");
      }

      const awardYearRaw = formData.get("awardYear");
      const awardYearText =
        typeof awardYearRaw === "string" ? awardYearRaw.trim() : "";
      if (!awardYearText) {
        throw new Error("AWARD_YEAR_REQUIRED");
      }
      const awardYear = Number(awardYearText);
      if (!Number.isInteger(awardYear) || awardYear < MIN_AWARD_YEAR || awardYear > MAX_AWARD_YEAR) {
        throw new Error("AWARD_YEAR_INVALID");
      }

      const body = awardUploadSchema.parse({
        competitionId: String(formData.get("competitionId") ?? ""),
        awardScope,
        awardLevel,
        awardYear,
        awardLevelText: formData.get("awardLevelText") ?? undefined,
      });

      const awardLevelText = sanitizeOptionalText(
        body.awardLevelText ?? "",
        { allowNewline: false, emptyToNull: true },
      );
      if (awardLevelText != null && awardLevelText.length > AWARD_LEVEL_TEXT_MAX_LENGTH) {
        throw new Error("AWARD_LEVEL_TEXT_TOO_LONG");
      }

      const competition = await getCompetitionById(body.competitionId);
      if (!competition) {
        throw new Error("COMPETITION_NOT_FOUND");
      }

      // 严格校验成员参数：超限或非法 UUID 直接 400，不再静默忽略。
      const memberIds = [
        ...new Set(
          formData
            .getAll("memberIds")
            .map((value) => String(value).trim())
            .filter((value) => value.length > 0 && value !== sessionUser.id),
        ),
      ];
      if (memberIds.length > MAX_MEMBERS) {
        throw new Error(`获奖成员不能超过 ${MAX_MEMBERS} 人。`);
      }
      if (memberIds.some((value) => !z.string().uuid().safeParse(value).success)) {
        throw new Error("成员参数不合法。");
      }

      // Validate everything that can fail cheaply before writing object storage.
      const variants = await saveAwardImageVariants({
        bytes: Buffer.from(await file.arrayBuffer()),
        competitionId: body.competitionId,
        fileName: file.name,
      });

      // 奖状与成员名单在同一事务内创建；数据库失败时补偿清理已写入的图片变体。
      let row;
      try {
        row = await createAwardWithMembers({
          userId: sessionUser.id!,
          competitionId: body.competitionId,
          competitionTitle: competition.title,
          awardScope: body.awardScope,
          awardLevel: body.awardLevel,
          awardYear: body.awardYear,
          awardLevelText,
          imageUrl: variants.imageUrl,
          imageThumbUrl: variants.imageThumbUrl,
          imageLargeUrl: variants.imageLargeUrl,
          memberIds,
        });
      } catch (error) {
        await deleteAwardImageVariants(variants);
        throw error;
      }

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
  return withApiGuard(request, { scope: "api:me:award-certificates:list", auth: true, requireCurrentAuthorization: true }, async ({ sessionUser }) =>
    NextResponse.json({ awards: await listMyAwards(sessionUser.id!) }));
}
