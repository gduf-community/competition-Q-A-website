import { NextResponse } from "next/server";
import { z } from "zod";

import { isMissingRelationError } from "@/lib/db/errors";
import {
  countPublishedClubContents,
  getClubBySlug,
  listPublishedClubContents,
} from "@/server/repositories/club-repository";

const queryTypeSchema = z
  .enum(["recruitment", "activity", "announcement", "event_summary"])
  .optional();

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params;
    const club = await getClubBySlug(slug);
    if (!club || !club.isActive) {
      return NextResponse.json({ message: "社团不存在。" }, { status: 404 });
    }

    const { searchParams } = new URL(request.url);
    const parsedType = queryTypeSchema.safeParse(
      searchParams.get("type") ?? undefined,
    );
    if (!parsedType.success) {
      return NextResponse.json(
        { message: "无效的内容类型参数。" },
        { status: 400 },
      );
    }
    const typeFilter = parsedType.data;

    const rawLimit = Number(searchParams.get("limit") ?? DEFAULT_LIMIT);
    const rawOffset = Number(searchParams.get("offset") ?? 0);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
        : DEFAULT_LIMIT;
    const offset =
      Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;

    const [contents, total] = await Promise.all([
      listPublishedClubContents(club.id, typeFilter, limit, offset),
      countPublishedClubContents(club.id, typeFilter),
    ]);

    return NextResponse.json({
      data: contents,
      pagination: { total, limit, offset },
    });
  } catch (error) {
    if (isMissingRelationError(error)) {
      return NextResponse.json({
        data: [],
        pagination: { total: 0, limit: DEFAULT_LIMIT, offset: 0 },
      });
    }
    console.error("[clubs/[slug]/contents:GET]", error);
    return NextResponse.json({ message: "获取社团内容失败。" }, { status: 500 });
  }
}
