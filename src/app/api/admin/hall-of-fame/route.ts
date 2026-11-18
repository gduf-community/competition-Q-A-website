import { NextResponse } from "next/server";
import { z } from "zod";

import { hasRole, isSuperAdminRole } from "@/lib/auth/authorization";
import { parseHallOfFameLevelSegment } from "@/lib/constants/hall-of-fame";
import {
  HALL_OF_FAME_ERROR_STATUS, hallOfFameInviteRequestUnionSchema,
  hallOfFameMemberStatusSchema, hallOfFameStatusSchema,
} from "@/lib/contracts/hall-of-fame";
import { isMissingRelationError } from "@/lib/db/errors";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  createHallOfFameEntry,
  HallOfFameInvitationError,
} from "@/server/repositories/hall-of-fame-repository";
import { listHallOfFameAdmin } from "@/server/services/hall-of-fame-management-service";

const maxInviteBodyBytes = 32_768;
const filtersSchema = z.strictObject({
  level: z.enum(["1", "2", "3"]).transform(value => parseHallOfFameLevelSegment(value)!).optional(),
  memberStatus: hallOfFameMemberStatusSchema.optional(),
  status: hallOfFameStatusSchema.optional(),
});

async function readInviteBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxInviteBodyBytes) {
        void reader.cancel().catch(() => undefined);
        throw new HallOfFameInvitationError("PAYLOAD_TOO_LARGE", "邀请请求过大。");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof TypeError) throw new SyntaxError();
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function mapCreateError(error: unknown) {
  if (error instanceof HallOfFameInvitationError) {
    return { code: error.code, status: HALL_OF_FAME_ERROR_STATUS[error.code], message: error.message };
  }
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return { code: "INVALID_INPUT", status: 400, message: "请核对邀请对象、等级、年份与入选理由。" };
  }

  if (isMissingRelationError(error)) {
    return {
      code: "UNAVAILABLE",
      status: 503,
      message: "名人堂功能尚未初始化，请先执行数据库迁移。",
    };
  }

  return { status: 500, message: "创建失败。" };
}

export async function GET(request: Request) {
  return withApiGuard(request, {
    scope: "api:admin:hall-of-fame:list", auth: true,
    requireCurrentAuthorization: true, redactErrorDetails: true,
    permission(user) {
      if (!isSuperAdminRole(user) && !hasRole(user, "supervisor")) throw new Error("Forbidden.");
    },
    onError() {
      return NextResponse.json({ code: "UNAVAILABLE", message: "暂时无法获取名人堂列表。" }, { status: 503 });
    },
  }, async ({ request: guarded, sessionUser }) => {
    const params = new URL(guarded.url).searchParams;
    const parsed = filtersSchema.safeParse(Object.fromEntries(params));
    if (!parsed.success || [...params.keys()].some(key => params.getAll(key).length !== 1)) {
      return NextResponse.json({ code: "INVALID_INPUT", message: "请核对筛选条件。" }, { status: 400 });
    }
    return NextResponse.json({
      data: await listHallOfFameAdmin(parsed.data),
      permissions: { canManage: isSuperAdminRole(sessionUser) },
    });
  });
}

export async function POST(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:admin:hall-of-fame:create",
      auth: true,
      requireCurrentAuthorization: true,
      redactErrorDetails: true,
      permission(sessionUser) {
        if (!isSuperAdminRole(sessionUser)) {
          throw new Error("Forbidden.");
        }
      },
      rateLimit: {
        namespace: "api:admin:hall-of-fame:create",
        limit: 10,
        windowMs: 60_000,
        requireDistributedInProduction: true,
        message: "创建操作过于频繁，请稍后再试。",
      },
      onError(error) {
        const mapped = mapCreateError(error);
        return NextResponse.json(
          { code: mapped.code, message: mapped.message },
          { status: mapped.status },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = hallOfFameInviteRequestUnionSchema.parse(await readInviteBody(guardedRequest));
      if (("userId" in body && !z.uuid().safeParse(body.userId).success) ||
          ("displayOrder" in body && body.displayOrder !== undefined &&
            (body.displayOrder < -2_147_483_648 || body.displayOrder > 2_147_483_647))) {
        return NextResponse.json({ code: "INVALID_INPUT", message: "邀请对象或排序无效。" }, { status: 400 });
      }
      const entry = await createHallOfFameEntry(body, sessionUser.id!);
      return NextResponse.json({ data: entry }, { status: 201 });
    },
  );
}
