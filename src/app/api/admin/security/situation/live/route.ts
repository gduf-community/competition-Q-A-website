import { NextResponse } from "next/server";

import { canAccessDashboard } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { maskIp } from "@/lib/security/ip-utils";
import { listRecentSituationAccessLogs } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

function formatSse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canAccessDashboard(sessionUser.role)) {
    return NextResponse.json({ message: "无权访问" }, { status: 403 });
  }

  const encoder = new TextEncoder();
  let latestTimestamp = Date.now() - 15_000;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const push = async () => {
        try {
          const rows = await listRecentSituationAccessLogs({
            since: new Date(latestTimestamp),
            limit: 80,
          });
          const ordered = [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          for (const row of ordered) {
            const ts = new Date(row.createdAt).getTime();
            if (ts <= latestTimestamp) continue;
            latestTimestamp = ts;
            controller.enqueue(
              encoder.encode(
                formatSse("access", {
                  id: row.id,
                  ip: row.ip,
                  maskedIp: maskIp(row.ip),
                  province: row.province,
                  city: row.city,
                  path: row.path,
                  method: row.method,
                  riskLevel: row.riskLevel,
                  isBlocked: row.isBlocked,
                  isWhitelisted: row.isWhitelisted,
                  createdAt: row.createdAt,
                }),
              ),
            );
          }
        } catch (error) {
          controller.enqueue(
            encoder.encode(
              formatSse("error", {
                message: "live stream failed",
                detail: error instanceof Error ? error.message : String(error),
              }),
            ),
          );
        }
      };

      controller.enqueue(encoder.encode(formatSse("ready", { ok: true })));
      void push();
      intervalId = setInterval(() => {
        void push();
      }, 4000);

      request.signal.addEventListener("abort", () => {
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
        controller.close();
      });
    },
    cancel() {
      if (intervalId) {
        clearInterval(intervalId);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
