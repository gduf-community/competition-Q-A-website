import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AWARD_LEVEL_MAX_LENGTH,
  AWARD_LEVEL_TEXT_MAX_LENGTH,
  MAX_AWARD_YEAR,
  MIN_AWARD_YEAR,
} from "@/lib/contracts/profiles";

import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeOptionalText } from "@/lib/security/text-sanitize";
import {
  deleteMyAward,
  updateMyAwardLevel,
} from "@/server/repositories/award-showcase-repository";
import { reportEvent } from "@/lib/server/observability";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const AWARD_SCOPES = ["亚洲级", "世界级", "国家级", "省级", "校级", "其他"] as const;

const updateAwardLevelSchema = z.object({
  awardScope: z.enum(AWARD_SCOPES),
  awardLevel: z.string().trim().min(1).max(AWARD_LEVEL_MAX_LENGTH),
  awardYear: z.number().int().min(MIN_AWARD_YEAR).max(MAX_AWARD_YEAR),
  awardLevelText: z.string().optional(),
});

function mapUpdateError(error: unknown) {
  if (error instanceof z.ZodError) {
    return { status: 400, message: "获奖等级参数不合法。" };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (isMissingRelationError(error)) {
    return {
      status: 503,
      message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。",
    };
  }

  if (error instanceof Error && error.message === "AWARD_LEVEL_TEXT_TOO_LONG") {
    return { status: 400, message: `显示奖项等级不能超过 ${AWARD_LEVEL_TEXT_MAX_LENGTH} 字符。` };
  }

  if (error instanceof Error && error.message === "AWARD_LEVEL_REQUIRED") {
    return { status: 400, message: "请选择获奖等级。" };
  }

  const message = error instanceof Error ? error.message : "保存失败。";
  const status =
    message.includes("不存在") ? 404 : message.includes("无权") ? 403 : 500;
  return { status, message };
}

export async function PATCH(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:update-level",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:update-level",
        limit: 20,
        windowMs: 60_000,
        message: "修改奖状等级过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapUpdateError(error);
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const { id } = await ctx.params;
      const raw = await guardedRequest.json();
      const awardLevel =
        raw && typeof raw === "object" && typeof (raw as { awardLevel?: unknown }).awardLevel === "string"
          ? sanitizeOptionalText((raw as { awardLevel: string }).awardLevel, {
              allowNewline: false,
              emptyToNull: true,
            }) ?? ""
          : (raw as { awardLevel?: unknown } | null)?.awardLevel;
      if (awardLevel === "") throw new Error("AWARD_LEVEL_REQUIRED");
      const body = updateAwardLevelSchema.parse(
        raw && typeof raw === "object" ? { ...raw, awardLevel } : raw,
      );

      const awardLevelText =
        sanitizeOptionalText(body.awardLevelText ?? "", {
          allowNewline: false,
          emptyToNull: true,
        }) ?? null;
      if (awardLevelText != null && awardLevelText.length > AWARD_LEVEL_TEXT_MAX_LENGTH) {
        throw new Error("AWARD_LEVEL_TEXT_TOO_LONG");
      }

      const changed = await updateMyAwardLevel(id, sessionUser.id!, {
        awardScope: body.awardScope,
        awardLevel: body.awardLevel,
        awardYear: body.awardYear,
        awardLevelText,
      });

      return NextResponse.json({ success: true, changed });
    },
  );
}

export async function DELETE(request: Request, ctx: RouteContext) {
  return withApiGuard(
    request,
    {
      scope: "api:me:award-certificates:delete",
      auth: true,
      requireCurrentAuthorization: true,
      rateLimit: {
        namespace: "api:me:award-certificates:delete",
        limit: 10,
        windowMs: 60_000,
        message: "撤销奖状操作过于频繁，请稍后再试。",
      },
      onError(error) {
        if (isMissingRelationError(error)) {
          return NextResponse.json(
            { message: "奖状功能尚未就绪，请联系管理员执行数据库迁移。" },
            { status: 503 },
          );
        }

        const message = error instanceof Error ? error.message : "撤销奖状失败。";
        const status =
          message.includes("不存在") ? 404 : message.includes("无权") ? 403 : 500;
        return NextResponse.json({ message }, { status });
      },
    },
    async ({ sessionUser }) => {
      const { id } = await ctx.params;
      await deleteMyAward(sessionUser.id!, id);
      await reportEvent({ userId: sessionUser.id!, eventType: "delete_award_certificate", targetType: "award_certificate",
        targetId: id, sourcePage: `/me/achievements/${id}`, metadata: { action: "owner_delete" } });
      return NextResponse.json({ success: true });
    },
  );
}
