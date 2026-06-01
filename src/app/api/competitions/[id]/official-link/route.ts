import { NextResponse } from "next/server";

import { reportApiError, reportEvent } from "@/lib/server/observability";
import { getCompetitionById } from "@/server/repositories/competition-repository";

function validateOfficialUrl(raw: string) {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅允许跳转到 http/https 官网链接。");
  }
  return parsed;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const competition = await getCompetitionById(id);
    if (!competition || competition.status === "draft") {
      return NextResponse.json({ message: "比赛不存在。" }, { status: 404 });
    }
    if (!competition.officialUrl) {
      return NextResponse.json({ message: "未配置官网链接。" }, { status: 400 });
    }

    const officialUrl = validateOfficialUrl(competition.officialUrl);

    await reportEvent({
      eventType: "click_official_link",
      targetType: "competition",
      targetId: competition.id,
      sourcePage: "/api/competitions/[id]/official-link",
      referrer: request.headers.get("referer"),
      metadata: {
        ctaType: competition.ctaType,
      },
    });

    return NextResponse.redirect(officialUrl);
  } catch (error) {
    await reportApiError(error, {
      scope: "api:competitions:official-link",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "跳转官网失败，请稍后重试。" },
      { status: 500 },
    );
  }
}

