import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { secureResponse } from "@/lib/security/response-headers";

const schema = z.object({
  id: z.uuid(),
  page: z.string().max(200).regex(/^\/(?:$|competitions|awards|clubs|hall-of-fame|profile|team)(?:\/[A-Za-z0-9-]+)*$/),
  cache: z.enum(["hit", "miss", "bypass"]),
}).strict();
const reply = (status: number, message: string) => secureResponse(NextResponse.json({ message }, { status }), "privateNoStore");

/** Server-to-server, write-only anonymous metrics; no business cookie or account grant. */
export async function POST(request: Request) {
  const token = process.env.PUBLIC_PORTAL_INGEST_TOKEN;
  if (!token || token.length < 32) return reply(503, "统计采集未配置。");
  const expected = Buffer.from(`Bearer ${token}`);
  const supplied = Buffer.from(request.headers.get("authorization") ?? "");
  if (request.headers.has("origin") || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return reply(403, "Forbidden.");
  }
  const reader = request.body?.getReader();
  if (!reader) return reply(400, "无效统计事件。");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 4096) { await reader.cancel(); return reply(413, "统计事件过大。"); }
      chunks.push(value);
    }
    const result = schema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!result.success) return reply(400, "无效统计事件。");
    const event = result.data;
    // Existing event UUID is an idempotency key: acknowledged only after durable SQL.
    await getDb().execute(sql`INSERT INTO event_log(id,event_type,target_type,source_page,metadata_json)
      VALUES (${event.id}::uuid,'portal.page_view','portal',${event.page},${JSON.stringify({ cache: event.cache })}::jsonb)
      ON CONFLICT(id) DO NOTHING`);
    return reply(202, "已记录。");
  } catch (error) {
    return error instanceof SyntaxError ? reply(400, "无效统计事件。") : reply(503, "统计采集暂不可用。");
  } finally { reader.releaseLock(); }
}
