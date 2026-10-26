import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { resolveCurrentSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { maskIp } from "@/lib/security/ip-utils";
import { jsonWithPrivateNoStore, secureResponse, withSecurityHeaders } from "@/lib/security/response-headers";
import { hydrateSituationGeoSnapshot, isGuangdongRegion } from "@/lib/security/situation-geo";
import { listRecentSituationAccessLogs } from "@/server/repositories/security-situation-repository";

export const dynamic = "force-dynamic";

// Per-process limits complement the shared connection-attempt rate limiter.
const connections = new Map<string, number>();
const MAX_CONNECTIONS = 50;
const MAX_AGE_MS = 60_000;

function formatSse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export async function GET(request: Request) {
  const response = await withApiGuard(request, {
    scope: "api:admin:security:situation:live", auth: true, requireCurrentAuthorization: true,
    redactErrorDetails: true,
    rateLimit: { namespace: "security:situation:live", limit: 30, windowMs: 60_000 },
  }, async ({ sessionUser }) => {
    if (!canManageSecurityCenter(sessionUser)) return jsonWithPrivateNoStore({ message: "无权访问" }, { status: 403 });
    const userId = sessionUser.id!;
    const total = [...connections.values()].reduce((a, b) => a + b, 0);
    if ((connections.get(userId) ?? 0) >= 2 || total >= MAX_CONNECTIONS) {
      return jsonWithPrivateNoStore({ message: "实时连接数已达上限。" }, { status: 429, headers: { "Retry-After": "5" } });
    }
    connections.set(userId, (connections.get(userId) ?? 0) + 1);
    const encoder = new TextEncoder();
    const deadline = Math.min(Date.now() + MAX_AGE_MS, sessionUser.sessionExpiresAt ?? 0);
    let latestTimestamp = Date.now() - 15_000;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let closeStream: (() => void) | undefined;
    const release = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(expiryTimer);
      request.signal.removeEventListener("abort", abort);
      const remaining = (connections.get(userId) ?? 1) - 1;
      if (remaining > 0) connections.set(userId, remaining); else connections.delete(userId);
    };
    const abort = () => closeStream?.();
    const authorized = async () => {
      if (closed || request.signal.aborted || Date.now() >= deadline) return false;
      const current = await resolveCurrentSessionUser(userId, sessionUser.sessionVersion ?? 0);
      return !closed && Date.now() < deadline && Boolean(current && canManageSecurityCenter(current));
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        closeStream = () => { if (!closed) { release(); controller.close(); } };
        const push = async () => {
          try {
            if (!await authorized()) { closeStream?.(); return; }
            const rows = await listRecentSituationAccessLogs({ since: new Date(latestTimestamp), limit: 80 });
            // Recheck after I/O too, so a revoke during the read cannot emit a batch.
            if (!await authorized()) { closeStream?.(); return; }
            for (const row of [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
              const ts = new Date(row.createdAt).getTime();
              if (ts <= latestTimestamp) continue;
              latestTimestamp = ts;
              const metadata = row.metadata ?? {};
              const geo = hydrateSituationGeoSnapshot({ ip: row.ip, country: row.country, province: row.province,
                city: row.city, isp: row.isp, lng: typeof metadata.lng === "number" ? metadata.lng : null,
                lat: typeof metadata.lat === "number" ? metadata.lat : null });
              controller.enqueue(encoder.encode(formatSse("access", {
                id: row.id, ip: row.ip, maskedIp: maskIp(row.ip), country: geo.country, province: geo.province,
                city: geo.city, path: row.path, method: row.method, riskLevel: row.riskLevel,
                isBlocked: row.isBlocked, isWhitelisted: row.isWhitelisted,
                isGuangdong: row.isGuangdong || isGuangdongRegion(geo), createdAt: row.createdAt,
              })));
            }
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
            // A slow consumer must reconnect instead of growing an unbounded queue.
            if ((controller.desiredSize ?? 0) < 0) { closeStream?.(); return; }
            timer = setTimeout(() => { void push(); }, 4000);
          } catch {
            // No raw DB/authorization errors are exposed, and no failing stream retries.
            closeStream?.();
          }
        };
        request.signal.addEventListener("abort", abort, { once: true });
        expiryTimer = setTimeout(() => closeStream?.(), Math.max(0, deadline - Date.now()));
        if (request.signal.aborted) { closeStream(); return; }
        controller.enqueue(encoder.encode(formatSse("ready", { ok: true })));
        void push();
      },
      cancel() { release(); },
    }, { highWaterMark: 128 });
    return new Response(stream, withSecurityHeaders({ headers: {
      "Content-Type": "text/event-stream; charset=utf-8", Connection: "keep-alive",
    } }, "eventStream"));
  });
  return response.headers.get("content-type")?.startsWith("text/event-stream") ? secureResponse(response, "eventStream") : response;
}
