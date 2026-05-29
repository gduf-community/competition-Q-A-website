import { NextResponse } from "next/server";
import { z } from "zod";
import { hash } from "bcryptjs";
import { eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { roleAssignments, users } from "@/lib/db/schema";

const teacherRegisterSchema = z.object({
  email: z.string().trim().toLowerCase().email("请输入有效邮箱"),
  password: z
    .string()
    .min(8, "密码至少需要 8 位")
    .regex(/[A-Za-z]/, "密码需包含字母")
    .regex(/\d/, "密码需包含数字"),
});

export async function POST(request: Request) {
  try {
    if (!isDatabaseConfigured()) {
      return NextResponse.json(
        { message: "当前环境未配置数据库，暂不可注册账号" },
        { status: 503 },
      );
    }

    const db = getDb();
    const body = teacherRegisterSchema.parse(await request.json());

    const emailExists = await db.query.users.findFirst({
      where: eq(users.email, body.email),
    });
    if (emailExists) {
      return NextResponse.json({ message: "该邮箱已注册" }, { status: 409 });
    }

    const teacherName = body.email.split("@")[0] ?? "教师用户";
    const passwordHash = await hash(body.password, 12);
    const created = await db
      .insert(users)
      .values({
        name: teacherName,
        email: body.email,
        studentNo: "123456789",
        college: "001",
        className: "001",
        grade: "2024",
        passwordHash,
        status: "active",
      })
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
      });

    const createdUser = created[0];
    if (!createdUser) {
      throw new Error("创建账号失败");
    }

    await db.insert(roleAssignments).values({
      userId: createdUser.id,
      role: "student_user",
      scopeType: "global",
    });

    return NextResponse.json(
      {
        user: createdUser,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues.map((e) => e.message).join("；");
      return NextResponse.json({ message }, { status: 400 });
    }
    console.error("[register/teacher] failed:", error);
    return NextResponse.json({ message: "注册失败，请稍后重试" }, { status: 500 });
  }
}
