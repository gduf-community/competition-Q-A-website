import { NextResponse } from "next/server";

import { getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates } from "@/lib/db/schema";
import { createCsrfErrorResponse } from "@/lib/security/api-guard";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { uploadFilesService } from "@/server/services/upload-service";

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/jpg"];
const MAX_SIZE = 5 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);

    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "请先登录。" }, { status: 401 });
    }

    if (!isDatabaseConfigured()) {
      return NextResponse.json(
        { message: "数据库未配置。" },
        { status: 503 },
      );
    }

    const formData = await request.formData();
    const file = formData.get("file");
    const competitionId = formData.get("competitionId");
    const competitionTitle = formData.get("competitionTitle");
    const awardLevel = formData.get("awardLevel");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { message: "请选择奖状图片。" },
        { status: 400 },
      );
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { message: "仅支持 PNG 和 JPG 格式的图片。" },
        { status: 400 },
      );
    }

    if (file.size > MAX_SIZE) {
      return NextResponse.json(
        { message: "奖状图片不能超过 5MB。" },
        { status: 400 },
      );
    }

    if (!competitionId || typeof competitionId !== "string") {
      return NextResponse.json(
        { message: "请指定关联的比赛。" },
        { status: 400 },
      );
    }

    if (!competitionTitle || typeof competitionTitle !== "string") {
      return NextResponse.json(
        { message: "请提供比赛名称。" },
        { status: 400 },
      );
    }

    const uploaded = await uploadFilesService({
      files: [file],
      scope: "award",
      competitionId,
    });

    const publicUrl = uploaded[0]?.publicUrl;
    if (!publicUrl) {
      return NextResponse.json({ message: "上传失败。" }, { status: 500 });
    }

    const db = getDb();
    const [row] = await db
      .insert(awardCertificates)
      .values({
        userId: sessionUser.id,
        competitionId,
        competitionTitle,
        awardLevel:
          typeof awardLevel === "string" && awardLevel ? awardLevel : null,
        imageUrl: publicUrl,
      })
      .returning({ id: awardCertificates.id });

    return NextResponse.json({ id: row.id, url: publicUrl });
  } catch (error) {
    const csrfResponse = createCsrfErrorResponse(error);
    if (csrfResponse) return csrfResponse;

    const rawMessage = error instanceof Error ? error.message : "";
    if (rawMessage.includes("does not match extension")) {
      return NextResponse.json(
        { message: "文件格式不匹配，请确认上传的是 PNG 或 JPG 格式的图片，而非改后缀名的文件。" },
        { status: 400 },
      );
    }
    if (rawMessage.includes("not allowed")) {
      return NextResponse.json(
        { message: "仅支持 PNG 和 JPG 格式的图片。" },
        { status: 400 },
      );
    }
    if (rawMessage.includes("exceeds limit") || rawMessage.includes("Single file exceeds")) {
      return NextResponse.json(
        { message: "图片大小不能超过 5MB。" },
        { status: 400 },
      );
    }

    console.error("[me/award-certificates] upload failed:", error);
    return NextResponse.json(
      { message: "奖状上传失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
