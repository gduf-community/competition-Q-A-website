import { NextResponse } from "next/server";
import { z } from "zod";

import {
  HALL_OF_FAME_ERROR_STATUS,
  meHallOfFameActiveUpdateSchema,
  meHallOfFameFirstSubmissionSchema,
} from "@/lib/contracts/hall-of-fame";
import { isDatabaseConfigured } from "@/lib/db/config";
import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import { withdrawUnpublishedHallEntry } from "@/server/services/hall-of-fame-management-service";
import {
  getMyHallOfFame,
  HallEnrollmentError,
  readEnrollmentJson,
  submitHallOfFame,
} from "@/server/services/hall-of-fame-enrollment-service";
import { HallPortraitError } from "@/server/services/hall-of-fame-portrait-service";

const updateSchema = z.union([
  meHallOfFameFirstSubmissionSchema,
  meHallOfFameActiveUpdateSchema.extend({ bio: meHallOfFameActiveUpdateSchema.shape.bio.default("") }),
]);

const inviteOnlyMessage = "仅受超级管理员邀请的用户可填写名人堂资料。";

function mapHallOfFameSelfServiceError(
  error: unknown,
  fallbackMessage: string,
) {
  if (error instanceof HallEnrollmentError) {
    return { code: error.code, status: HALL_OF_FAME_ERROR_STATUS[error.code], message: error.message };
  }
  if (error instanceof HallPortraitError) return { status: error.status, message: error.message };
  if (isMissingRelationError(error)) return { code: "UNAVAILABLE", status: 503, message: "名人堂暂不可用。" };
  if (error instanceof z.ZodError) {
    const message = error.issues.map((issue) => issue.message).join("；");
    return { status: 400, message };
  }

  if (error instanceof SyntaxError) {
    return { status: 400, message: "请求体格式不正确。" };
  }

  if (error instanceof Error) {
    if (error.message === "名人堂申请不存在。") {
      return { status: 404, message: error.message };
    }
  }

  return { status: 500, message: fallbackMessage };
}

export async function POST() {
  return NextResponse.json({ message: inviteOnlyMessage }, { status: 403 });
}

export async function PUT(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:hall-of-fame:update",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      rateLimit: {
        namespace: "api:me:hall-of-fame:update",
        limit: 10,
        windowMs: 10 * 60 * 1000,
        message: "更新过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameSelfServiceError(error, "更新失败。");
        return NextResponse.json(
          { code: mapped.code, message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      if (!isDatabaseConfigured()) {
        return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
      }

      const body = updateSchema.parse(await readEnrollmentJson(guardedRequest));
      return NextResponse.json(await submitHallOfFame(sessionUser.id!, body));
    },
  );
}

export async function DELETE(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:hall-of-fame:withdraw",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      rateLimit: {
        namespace: "api:me:hall-of-fame:withdraw",
        limit: 10,
        windowMs: 10 * 60 * 1000,
        message: "撤回操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameSelfServiceError(error, "撤回失败。");
        return NextResponse.json(
          { code: mapped.code, message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ sessionUser }) => {
      if (!isDatabaseConfigured()) {
        return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
      }

      await withdrawUnpublishedHallEntry({ userId: sessionUser.id! }, sessionUser.id!);
      return NextResponse.json({ success: true });
    },
  );
}

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:me:hall-of-fame:read",
    auth: true,
    requireCurrentAuthorization: true,
    redactErrorDetails: true,
    onError() {
      return NextResponse.json({ code: "UNAVAILABLE", message: "名人堂暂不可用。" }, { status: 503 });
    },
  }, async ({ sessionUser }) => {
    return NextResponse.json({ entry: await getMyHallOfFame(sessionUser.id!) });
  });
}
