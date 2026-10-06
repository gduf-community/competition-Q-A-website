import { NextResponse } from "next/server";
import { z } from "zod";

import { isDatabaseConfigured } from "@/lib/db/config";
import { withApiGuard } from "@/lib/security/api-guard";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import {
  getForUser,
  updateHallOfFameEntry,
  withdrawHallOfFameApplication,
} from "@/server/repositories/hall-of-fame-repository";

const updateSchema = z.object({
  tag: z.string().min(1).max(120),
  bio: z.string().max(500).optional(),
});

const inviteOnlyMessage = "仅受超级管理员邀请的用户可填写名人堂资料。";

function mapHallOfFameSelfServiceError(
  error: unknown,
  fallbackMessage: string,
) {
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
      rateLimit: {
        namespace: "api:me:hall-of-fame:update",
        limit: 10,
        windowMs: 10 * 60 * 1000,
        message: "更新过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameSelfServiceError(error, "更新失败。");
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

      const existing = await getForUser(sessionUser.id!);
      if (!existing || existing.status === "hidden") {
        return NextResponse.json({ message: inviteOnlyMessage }, { status: 403 });
      }

      const body = updateSchema.parse(await guardedRequest.json());
      const entry = await updateHallOfFameEntry(existing.id, {
        tag: sanitizePlainText(body.tag, { allowNewline: false }),
        bio: sanitizeOptionalText(body.bio, { emptyToNull: true }) ?? "",
        status: existing.status === "invited" ? "candidate" : existing.status,
      });

      return NextResponse.json({ id: entry.id, status: entry.status });
    },
  );
}

export async function DELETE(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:hall-of-fame:withdraw",
      auth: true,
      rateLimit: {
        namespace: "api:me:hall-of-fame:withdraw",
        limit: 10,
        windowMs: 10 * 60 * 1000,
        message: "撤回操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapHallOfFameSelfServiceError(error, "撤回失败。");
        return NextResponse.json(
          { message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ sessionUser }) => {
      if (!isDatabaseConfigured()) {
        return NextResponse.json({ message: "数据库未配置。" }, { status: 503 });
      }

      await withdrawHallOfFameApplication(sessionUser.id!);
      return NextResponse.json({ success: true });
    },
  );
}

export async function GET(request: Request) {
  return withApiGuard(request, { scope: "api:me:hall-of-fame:read", auth: true }, async ({ sessionUser }) => {
    const record = await getForUser(sessionUser.id!);
    const entry = record ? { tag: record.tag, bio: record.status === "active" ? record.adminBio ?? record.bio : record.bio, status: record.status } : null;
    return NextResponse.json({ entry });
  });
}
