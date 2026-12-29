import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import type { SessionUser } from "@/lib/auth/session";
import type { AccessLogRecord } from "@/lib/security/types";

const turn = () => new Promise(resolve => setImmediate(resolve));
function live() {
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let sequence = 0, authorizations = 0, reads = 0, hydrations = 0;
  const users = new Map<string, SessionUser>();
  let logs: AccessLogRecord[] = [];
  let afterRead: (() => void) | undefined;
  const exported: Record<string, unknown> = {};
  const code = ts.transpileModule(readFileSync("src/server/services/security-situation-live-service.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports: exported, Request, Response, Headers, ReadableStream, TextEncoder, Date,
    setTimeout(callback: () => void, delay: number) { timers.set(++sequence, { callback, delay }); return sequence; },
    clearTimeout(id: number) { timers.delete(id); },
    require(name: string) {
      if (name === "@/lib/auth/authorization") return { canManageSecurityCenter: (user: SessionUser) => user.roles.includes("security_admin") };
      if (name === "@/lib/auth/operator-session") return { async resolveCurrentSessionUsers(ids: string[]) {
        authorizations++; return new Map(ids.flatMap(id => users.has(id) ? [[id, users.get(id)]] : []));
      } };
      if (name === "@/lib/security/ip-utils") return { maskIp: (ip: string) => ip };
      if (name === "@/lib/security/response-headers") return { withSecurityHeaders: (value: ResponseInit) => value, jsonWithPrivateNoStore: (value: unknown, options: ResponseInit) => Response.json(value, options) };
      if (name === "@/lib/security/situation-geo") return { hydrateSituationGeoSnapshot: (value: unknown) => { hydrations++; return value; }, isGuangdongRegion: () => false };
      if (name === "@/server/repositories/security-situation-repository") return { async listRecentSituationAccessLogs(input: { after: { createdAt: string; id: number }; limit: number }) {
        reads++; const cursor = input.after;
        const result = logs.filter(log => new Date(log.createdAt).getTime() > new Date(cursor.createdAt).getTime() ||
          (new Date(log.createdAt).getTime() === new Date(cursor.createdAt).getTime() && log.id > cursor.id)).slice(0, input.limit);
        afterRead?.(); return result;
      } };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  const open = exported.openSituationLiveStream as typeof import("@/server/services/security-situation-live-service").openSituationLiveStream;
  return {
    user(id: string) {
      const user: SessionUser = { id, name: "synthetic", role: "security_admin", roles: ["security_admin"], scopedCompetitionIds: [], scopedClubSlugs: [], source: "authjs", sessionVersion: 2, sessionExpiresAt: Date.now() + 60_000 };
      users.set(id, user); return user;
    },
    open(user: SessionUser, cursor?: string) { return open(new Request("http://localhost/api/admin/security/situation/live", { headers: cursor ? { "last-event-id": cursor } : undefined }), user); },
    rows(value: AccessLogRecord[]) { logs = value; },
    afterRead(value: () => void) { afterRead = value; },
    revoke(id: string) { users.delete(id); },
    async tick() {
      const entry = [...timers.entries()].sort((a, b) => a[1].delay - b[1].delay)[0];
      assert.ok(entry); timers.delete(entry[0]); entry[1].callback(); await turn();
    },
    counts: () => ({ authorizations, reads, hydrations, timers: timers.size }),
  };
}
function event(id: number, createdAt = new Date(Date.now() - 1000).toISOString()): AccessLogRecord {
  return { id, createdAt, ip: "198.51.100.10", ipHash: null, country: null, province: null, city: null, isp: null,
    path: "/synthetic", method: "GET", userAgent: null, referer: null, isGuangdong: false, isWhitelisted: false,
    isBlocked: false, riskLevel: "low", reason: null, userId: null, metadata: {} };
}
const text = (value: Uint8Array | undefined) => new TextDecoder().decode(value);

test("50 live connections share one log read and two current authorization batches per tick", async () => {
  const h = live();
  const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
  for (let index = 0; index < 50; index++) {
    const response = h.open(h.user(`user-${Math.floor(index / 2)}`));
    assert.equal(response.status, 200); readers.push(response.body!.getReader());
  }
  assert.equal(h.open(h.user("overflow")).status, 429);
  for (const reader of readers) assert.match(text((await reader.read()).value), /event: ready/);
  const timestamp = new Date(Date.now() - 1000).toISOString();
  h.rows([event(1, timestamp), event(2, timestamp)]);
  await h.tick();
  assert.equal(h.counts().reads, 1); assert.equal(h.counts().authorizations, 2);
  assert.equal(h.counts().hydrations, 2, "fan-out must reuse each encoded geographic snapshot");
  for (const reader of readers) {
    assert.match(text((await reader.read()).value), /"id":1/);
    assert.match(text((await reader.read()).value), /"id":2/);
    assert.match(text((await reader.read()).value), /heartbeat/);
  }
  await Promise.all(readers.map(reader => reader.cancel())); assert.equal(h.counts().timers, 0);
});

test("live rechecks after shared I/O and emits no batch following a revoke", async () => {
  const h = live(), user = h.user("revoked");
  const reader = h.open(user).body!.getReader(); await reader.read();
  h.rows([event(1)]); h.afterRead(() => h.revoke(user.id!));
  await h.tick(); assert.equal((await reader.read()).done, true);
  assert.equal(h.counts().authorizations, 2); assert.equal(h.counts().timers, 0);
});

test("live reconnect resumes after the last exact timestamp/id and expiry releases capacity", async () => {
  const h = live(), user = h.user("resume");
  const first = h.open(user).body!.getReader(); await first.read();
  const timestamp = new Date(Date.now() - 1000).toISOString().replace(/\d{3}Z$/, "123456Z");
  h.rows([event(1, timestamp), event(2, timestamp)]); await h.tick();
  const frame = text((await first.read()).value), cursor = frame.match(/^id: (.+)$/m)![1];
  await first.cancel();
  const next = h.open(user, cursor).body!.getReader(); await next.read(); await h.tick();
  assert.match(text((await next.read()).value), /"id":2/);
  assert.match(text((await next.read()).value), /heartbeat/); await next.cancel();
  const expired = h.open({ ...user, sessionExpiresAt: Date.now() - 1 }).body!.getReader();
  assert.equal((await expired.read()).done, true); assert.equal(h.counts().timers, 0);
});
