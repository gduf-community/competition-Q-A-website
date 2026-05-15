import { NextResponse } from "next/server";

import { listPublishedNotices } from "@/server/repositories/notice-repository";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function parseLimit(raw: string | null) {
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.floor(parsed));
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseLimit(searchParams.get("limit"));
    const notices = await listPublishedNotices(limit);
    return NextResponse.json({ notices });
  } catch (error) {
    console.error("[notices/published] list failed:", error);
    return NextResponse.json(
      { message: "加载通知失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
