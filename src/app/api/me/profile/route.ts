import { NextResponse } from "next/server";
import { z } from "zod";

import { getMissingRelationSetupMessage } from "@/lib/db/errors";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import {
  sanitizeOptionalText,
  sanitizePlainText,
  sanitizeTextArray,
} from "@/lib/security/text-sanitize";
import {
  getMeProfile,
  updateMeProfile,
} from "@/server/repositories/me-profile-repository";
import { resolveUserTitles } from "@/server/services/user-title-service";

export async function GET() {
  const sessionUser = await getSessionUser();
  if (!sessionUser.id) {
    return NextResponse.json({ message: "请先登录。" }, { status: 401 });
  }

  const data = await getMeProfile(sessionUser.id);
  const titles = await resolveUserTitles(sessionUser.id);

  return NextResponse.json({ data, titles });
}

const updateSchema = z.object({
  name: z.string().min(1, "姓名不能为空").max(100).optional(),
  studentNo: z.union([z.literal(""), z.string().length(9, "学号须为恰好9位字母或数字").regex(/^[A-Za-z0-9]{9}$/, "学号须为恰好9位字母或数字")]).optional(),
  college: z.string().max(120).optional(),
  major: z.string().max(120).optional(),
  grade: z.string().max(64).optional(),
  phone: z.string().max(64).optional(),
  nickname: z.string().max(100).nullable().optional(),
  gender: z.enum(["male", "female", "other"]).nullable().optional(),
  birthday: z.string().nullable().optional(),
  schoolName: z.string().max(200).nullable().optional(),
  department: z.string().max(120).nullable().optional(),
  enrollmentYear: z
    .number()
    .int()
    .min(1990)
    .max(2100)
    .nullable()
    .optional(),
  educationLevel: z.string().max(64).nullable().optional(),
  inSchoolStatus: z
    .enum(["yes", "no", "graduated"])
    .nullable()
    .optional(),
  publicBio: z.string().max(500).nullable().optional(),
  skillTags: z.array(z.string().max(30)).max(10).optional(),
  publicShowAvatar: z.boolean().optional(),
  publicShowCollegeMajor: z.boolean().optional(),
  publicShowTitles: z.boolean().optional(),
});

export async function PUT(request: Request) {
  return withApiGuard(
    request,
    {
      scope: "api:me:profile:update",
      auth: true,
      rateLimit: {
        namespace: "api:me:profile:update",
        limit: 20,
        windowMs: 60_000,
        message: "个人资料保存过于频繁，请稍后再试。",
      },
      onError(error) {
        if (error instanceof z.ZodError) {
          const message = error.issues.map((e) => e.message).join("；");
          return NextResponse.json({ message }, { status: 400 });
        }

        const setupMessage = getMissingRelationSetupMessage(
          error,
          "user_profile",
          "个人资料",
        );
        if (setupMessage) {
          return NextResponse.json({ message: setupMessage }, { status: 503 });
        }

        return NextResponse.json(
          { message: "更新个人资料失败，请稍后重试。" },
          { status: 500 },
        );
      },
    },
    async ({ request: guardedRequest, sessionUser }) => {
      const body = updateSchema.parse(await guardedRequest.json());
      await updateMeProfile(sessionUser.id!, {
        ...body,
        name:
          body.name === undefined
            ? undefined
            : sanitizePlainText(body.name, { allowNewline: false }),
        studentNo:
          body.studentNo === undefined
            ? undefined
            : sanitizePlainText(body.studentNo, { allowNewline: false }),
        college:
          body.college === undefined
            ? undefined
            : sanitizePlainText(body.college, { allowNewline: false }),
        major:
          body.major === undefined
            ? undefined
            : sanitizePlainText(body.major, { allowNewline: false }),
        grade:
          body.grade === undefined
            ? undefined
            : sanitizePlainText(body.grade, { allowNewline: false }),
        phone:
          body.phone === undefined
            ? undefined
            : sanitizePlainText(body.phone, { allowNewline: false }),
        nickname: sanitizeOptionalText(body.nickname, {
          allowNewline: false,
          emptyToNull: true,
        }),
        schoolName: sanitizeOptionalText(body.schoolName, {
          allowNewline: false,
          emptyToNull: true,
        }),
        department: sanitizeOptionalText(body.department, {
          allowNewline: false,
          emptyToNull: true,
        }),
        educationLevel: sanitizeOptionalText(body.educationLevel, {
          allowNewline: false,
          emptyToNull: true,
        }),
        publicBio: sanitizeOptionalText(body.publicBio, {
          emptyToNull: true,
        }),
        skillTags:
          body.skillTags === undefined
            ? undefined
            : sanitizeTextArray(body.skillTags, { allowNewline: false }),
      });

      const data = await getMeProfile(sessionUser.id!);
      const titles = await resolveUserTitles(sessionUser.id!);

      return NextResponse.json({ data, titles });
    },
  );
}
