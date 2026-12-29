import { canManageSecurityCenter } from "@/lib/auth/authorization";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUsers } from "@/lib/auth/operator-session";
import { maskIp } from "@/lib/security/ip-utils";
import { jsonWithPrivateNoStore, withSecurityHeaders } from "@/lib/security/response-headers";
import { hydrateSituationGeoSnapshot, isGuangdongRegion } from "@/lib/security/situation-geo";
import type { AccessLogRecord } from "@/lib/security/types";
import { listRecentSituationAccessLogs } from "@/server/repositories/security-situation-repository";

type Cursor = { createdAt: string; id: number };
type Connection = {
  userId: string;
  version: number;
  deadline: number;
  cursor: Cursor;
  send: (frame: Uint8Array) => boolean;
  close: () => void;
};
const clients = new Set<Connection>();
const encoder = new TextEncoder();
const readyFrame = encoder.encode("event: ready\ndata: {\"ok\":true}\n\n");
const heartbeatFrame = encoder.encode(": heartbeat\n\n");
const BATCH_SIZE = 500;
let buffer: Array<{ row: AccessLogRecord; frame: Uint8Array }> = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;

function compareCursor(a: Cursor, b: Cursor) {
  const time = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  if (time) return time;
  const fraction = (value: string) => (value.match(/\.(\d+)/)?.[1] ?? "").padEnd(6, "0");
  return fraction(a.createdAt).localeCompare(fraction(b.createdAt)) || a.id - b.id;
}

function initialCursor(request: Request): Cursor {
  const fallback = { createdAt: new Date(Date.now() - 15_000).toISOString(), id: 0 };
  const value = request.headers.get("last-event-id");
  if (!value || value.length > 200) return fallback;
  const split = value.lastIndexOf(":");
  try {
    const cursor = { createdAt: decodeURIComponent(value.slice(0, split)), id: Number(value.slice(split + 1)) };
    const timestamp = new Date(cursor.createdAt).getTime();
    return split > 0 && Number.isSafeInteger(cursor.id) && cursor.id > 0 &&
      timestamp >= Date.now() - 24 * 60 * 60_000 && timestamp <= Date.now() ? cursor : fallback;
  } catch { return fallback; }
}

function authorized(client: Connection, users: Map<string, SessionUser>) {
  const current = users.get(client.userId);
  return clients.has(client) && Date.now() < client.deadline && current?.sessionVersion === client.version && canManageSecurityCenter(current);
}

function encodeAccessFrame(row: AccessLogRecord) {
  const metadata = row.metadata ?? {};
  const geo = hydrateSituationGeoSnapshot({ ip: row.ip, country: row.country, province: row.province,
    city: row.city, isp: row.isp, lng: typeof metadata.lng === "number" ? metadata.lng : null,
    lat: typeof metadata.lat === "number" ? metadata.lat : null });
  const data = {
    id: row.id, ip: row.ip, maskedIp: maskIp(row.ip), country: geo.country, province: geo.province,
    city: geo.city, isp: geo.isp, path: row.path, method: row.method, riskLevel: row.riskLevel,
    reason: row.reason, isBlocked: row.isBlocked, isWhitelisted: row.isWhitelisted,
    isGuangdong: row.isGuangdong || isGuangdongRegion(geo), createdAt: new Date(row.createdAt).toISOString(),
  };
  return encoder.encode(`id: ${encodeURIComponent(row.createdAt)}:${row.id}\nevent: access\ndata: ${JSON.stringify(data)}\n\n`);
}

function schedule(delay: number) {
  if (timer || running || !clients.size) return;
  timer = setTimeout(() => { timer = undefined; void push(); }, delay);
}

async function push() {
  if (running || !clients.size) return;
  running = true;
  const batch = [...clients];
  let saturated = false;
  try {
    const before = await resolveCurrentSessionUsers(batch.map(client => client.userId));
    const active = batch.filter(client => {
      if (authorized(client, before)) return true;
      client.close(); return false;
    });
    if (!active.length) return;
    const earliest = active.reduce((cursor, client) => compareCursor(client.cursor, cursor) < 0 ? client.cursor : cursor, active[0].cursor);
    const canReplay = buffer.length && compareCursor(earliest, buffer[0].row) >= 0;
    const after = canReplay ? buffer[buffer.length - 1].row : earliest;
    const rows = await listRecentSituationAccessLogs({ after, limit: BATCH_SIZE });
    saturated = rows.length === BATCH_SIZE;
    const frames = rows.map(row => ({ row, frame: encodeAccessFrame(row) }));
    buffer = (canReplay ? [...buffer, ...frames] : frames).slice(-BATCH_SIZE * 2);
    // One fresh, independent authorization snapshot after log I/O for every active user.
    const current = await resolveCurrentSessionUsers(active.map(client => client.userId));
    for (const client of active) {
      if (!authorized(client, current)) { client.close(); continue; }
      for (const { row, frame } of buffer) {
        if (compareCursor(row, client.cursor) <= 0) continue;
        if (!client.send(frame)) break;
        client.cursor = row;
      }
      client.send(heartbeatFrame);
    }
  } catch {
    for (const client of batch) client.close();
  } finally {
    running = false;
    if (!clients.size) buffer = [];
    schedule(saturated ? 0 : 4000);
  }
}

export function openSituationLiveStream(request: Request, sessionUser: SessionUser) {
  const userId = sessionUser.id!;
  if (clients.size >= 50 || [...clients].filter(client => client.userId === userId).length >= 2) {
    return jsonWithPrivateNoStore({ message: "实时连接数已达上限。" }, { status: 429, headers: { "Retry-After": "5" } });
  }
  const deadline = Math.min(Date.now() + 60_000, sessionUser.sessionExpiresAt ?? 0);
  let client: Connection;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const abort = () => client.close();
  const release = () => {
    if (closed) return;
    closed = true;
    clients.delete(client);
    clearTimeout(expiry);
    request.signal.removeEventListener("abort", abort);
    if (!clients.size) { clearTimeout(timer); timer = undefined; buffer = []; }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      client = {
        userId, version: sessionUser.sessionVersion ?? 0, deadline, cursor: initialCursor(request),
        close() { if (!closed) { release(); controller.close(); } },
        send(frame) {
          if (closed || request.signal.aborted || Date.now() >= deadline) { client.close(); return false; }
          controller.enqueue(frame);
          if ((controller.desiredSize ?? 0) < 0) { client.close(); return false; }
          return true;
        },
      };
      clients.add(client);
      request.signal.addEventListener("abort", abort, { once: true });
      expiry = setTimeout(() => client.close(), Math.max(0, deadline - Date.now()));
      if (request.signal.aborted) { client.close(); return; }
      client.send(readyFrame);
      schedule(0);
    },
    cancel() { release(); },
  }, { highWaterMark: BATCH_SIZE + 2 });
  return new Response(stream, withSecurityHeaders({ headers: {
    "Content-Type": "text/event-stream; charset=utf-8", Connection: "keep-alive",
  } }, "eventStream"));
}
