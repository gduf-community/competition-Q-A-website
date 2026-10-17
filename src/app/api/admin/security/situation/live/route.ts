import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { getSessionUser } from "@/lib/auth/session";
import { maskIp, normalizeValidIp } from "@/lib/security/ip-utils";
import { readIpGeoMappings } from "@/server/repositories/security-ip-geo-repository";
import { jsonWithPrivateNoStore, withSecurityHeaders } from "@/lib/security/response-headers";
import {
  hydrateSituationGeoSnapshot,
  isGuangdongRegion,
} from "@/lib/security/situation-geo";
import { listRecentSituationAccessLogs } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

function formatSse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!canManageSecurityCenter(sessionUser)) {
    return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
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
          const mappings = await readIpGeoMappings(rows.map(row => row.ip));
          for (const row of ordered) {
            const ts = new Date(row.createdAt).getTime();
            if (ts <= latestTimestamp) continue;
            latestTimestamp = ts;
            const metadata = row.metadata ?? {};
            const geo = hydrateSituationGeoSnapshot({
              mapping: mappings.get(normalizeValidIp(row.ip) ?? ""),
              ip: row.ip,
              country: row.country,
              province: row.province,
              city: row.city,
              isp: row.isp,
              lng: typeof metadata.lng === "number" ? metadata.lng : null,
              lat: typeof metadata.lat === "number" ? metadata.lat : null,
            });
            controller.enqueue(
              encoder.encode(
                formatSse("access", {
                  id: row.id,
                  ip: row.ip,
                  maskedIp: maskIp(row.ip),
                  country: geo.country,
                  province: geo.province,
                  city: geo.city,
                  path: row.path,
                  method: row.method,
                  riskLevel: row.riskLevel,
                  isBlocked: row.isBlocked,
                  isWhitelisted: row.isWhitelisted,
                  isGuangdong: row.isGuangdong || isGuangdongRegion(geo),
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

  return new Response(stream, withSecurityHeaders({
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
    },
  }, "eventStream"));
}
