import { withPublicReadTiming } from "@/lib/server/public-read-timing";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { NextResponse } from "next/server";

import { reportApiError } from "@/lib/server/observability";
import {
  countPublishedNotices,
  listPublishedNotices,
} from "@/server/repositories/notice-repository";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 10_000;

function parseLimit(raw: string | null) {
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.floor(parsed));
}

function parseOffset(raw: string | null) {
  if (!raw) return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 0;
  }
  return Math.min(MAX_OFFSET, Math.floor(parsed));
}

export async function GET(request: Request) {
  return withPublicReadTiming(request, "notices", async (request, measure) => {
    try {
      const { searchParams } = new URL(request.url);
      const limit = parseLimit(searchParams.get("limit"));
      const offset = parseOffset(searchParams.get("offset"));
      const [notices, total] = await measure("data", () => Promise.all([
        listPublishedNotices(limit, offset),
        countPublishedNotices(),
      ]));
      const resolved = await measure("assets", () => resolvePublicAssetUrls({ notices }));
      return NextResponse.json({
        ...resolved,
        total,
        limit,
        offset,
        hasMore: offset + notices.length < total,
      });
    } catch (error) {
      await reportApiError(error, {
        scope: "api:notices:published",
        request,
        statusCode: 500,
      });
      return NextResponse.json(
        { message: "加载通知失败，请稍后重试。" },
        { status: 500 },
      );
    }
  });
}
