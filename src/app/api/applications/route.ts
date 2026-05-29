import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import {
  enforceRateLimit,
  RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { submitApplicationService } from "@/server/services/application-service";

const teamMemberSchema = z.object({
  name: z.string().min(2),
  studentId: z.string().min(6),
  college: z.string().min(2),
  major: z.string().min(2),
  grade: z.string().min(1),
  phone: z.string().min(6),
  email: z.string().email(),
});

const submitSchema = z.object({
  competitionId: z.string().min(1),
  applicantName: z.string().min(2),
  studentId: z.string().min(6),
  college: z.string().min(2),
  major: z.string().min(2),
  grade: z.string().min(1),
  phone: z.string().min(6),
  email: z.string().email(),
  statement: z.string().min(12),
  teamName: z.string().optional(),
  teamMembers: z.array(teamMemberSchema).optional(),
  mode: z.enum(["individual", "team"]),
});

export async function POST(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json(
        { message: "请先登录后再提交报名。" },
        { status: 401 },
      );
    }
    const rateLimitKey = resolveRateLimitClientKey(request, sessionUser.id);
    enforceRateLimit({
      namespace: "api:applications:submit",
      key: rateLimitKey,
      limit: 6,
      windowMs: 60_000,
      message: "报名提交过于频繁，请稍后再试。",
    });

    const body = submitSchema.parse(await request.json());
    const application = await submitApplicationService({
      ...body,
      applicantUserId: sessionUser.id,
    });
    return NextResponse.json({ application }, { status: 201 });
  } catch (error) {
    if (error instanceof RateLimitExceededError) {
      return NextResponse.json(
        { message: error.message },
        {
          status: 429,
          headers: { "Retry-After": String(error.retryAfterSeconds) },
        },
      );
    }
    const message =
      error instanceof Error ? error.message : "报名提交失败。";
    return NextResponse.json({ message }, { status: 400 });
  }
}
