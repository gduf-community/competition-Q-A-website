import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = process.cwd();
const limit = 1024 * 1024;
const actorId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const clubSlug = "synthetic-club";
const previousSecret = process.env.AUTH_SECRET;
process.env.AUTH_SECRET = "synthetic-bounded-json-test-secret";
after(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

type Context = { params: Promise<{ id: string; clubSlug: string }> };
type Handler = (request: Request, context: Context) => Promise<Response>;
type Route = Record<string, Handler>;
type Reader = (request: Request) => Promise<unknown>;
type Mode = "active" | "anonymous" | "revoked" | "disabled" | "store-error";
type Kind = "create" | "update" | "command" | "contacts" | "users";

// Execute the actual route, guard, origin/CSRF, permissions and session resolver.
// Auth.js token extraction, persisted rows and business writes are external fixtures.
function fixture(mode: Mode = "active", role = "super_admin", clubScopes: string[] = []) {
  const state = { writes: 0, targetReads: 0, currentUserReads: 0, targetRoles: ["student_user"] };
  const storedUser = { id: actorId, name: "合成管理员", status: mode === "disabled" ? "disabled" : "active", sessionVersion: 3 };
  const target = () => ({ id: targetId, name: "合成目标", status: "active", roleAssignments: state.targetRoles.map(role => ({ role })) });
  const write = async () => { state.writes++; return { id: targetId }; };
  const mocks: Record<string, unknown> = {
    "next-auth/jwt": { getToken: async () => mode === "anonymous" ? null : { uid: actorId, sessionVersion: 3, exp: Math.floor(Date.now() / 1000) + 60 } },
    "next/headers": { headers: async () => new Headers() },
    "@/lib/auth/auth": { auth: async () => mode === "anonymous" ? null : { user: { id: actorId, name: "历史会话", role, roles: [role] } } },
    "@/lib/db/config": { isDemoDataEnabled: () => false, isDatabaseConfigured: () => true },
    "@/lib/db/schema": { users: { id: "id" }, roleAssignments: { userId: "userId", revokedAt: "revokedAt", expiresAt: "expiresAt" } },
    "@/lib/db/client": { getDb: () => ({
      select: () => ({ from: () => ({ leftJoin: () => ({ where: async () => {
        state.currentUserReads++;
        if (mode === "store-error") throw new Error("SyntheticAuthorizationStoreFailure");
        // The real JOIN filters disabled users, but retains an active user with
        // a null assignment when all grants have been revoked.
        if (mode === "disabled") return [];
        const assignments = mode === "revoked" ? [] : [
          { id: "global-grant", userId: actorId, role, scopeType: "global", competitionId: null, clubSlug: null, revokedAt: null, expiresAt: null },
          ...clubScopes.map(clubSlug => ({ id: "club-" + clubSlug, userId: actorId, role: "club_admin", scopeType: "club", clubSlug, competitionId: null, revokedAt: null, expiresAt: null })),
        ];
        return assignments.length ? assignments.map(assignment => ({ user: storedUser, assignment })) : [{ user: storedUser, assignment: null }];
      } }) }) }),
    }) },
    "@/lib/security/personal-data": { resolveStoredEmail: () => "synthetic@example.invalid" },
    "@/lib/data/clubs": { clubsData: [{ id: clubSlug }] },
    "@/lib/server/observability": { reportEvent: async () => {}, reportApiError: async () => {} },
    "@/lib/security/security-event": { resolveClientIp: () => "203.0.113.8" },
    "@/lib/security/rate-limit": {
      enforceRateLimit: async () => {}, resolveRateLimitClientKey: () => "synthetic",
      RateLimitConfigurationError: class extends Error {},
    },
    "@/server/services/club-content-service": {
      createClubContent: write, updateClubContent: write, executeClubContentAction: write, updateClubAdminAssignment: write,
    },
    "@/server/repositories/application-repository": {
      getApplicationDetailForUser: async () => { state.targetReads++; return { accessRole: "owner", status: "submitted" }; },
    },
    "@/server/services/application-service": { withdrawApplicationService: write },
    "@/server/repositories/club-repository": {
      getClubContentWriteState: async () => ({ id: targetId, clubSlug, status: "draft" }),
      upsertClubContacts: write, getClubContacts: async () => [],
    },
    "@/server/repositories/user-repository": {
      getAdminUserById: async () => { state.targetReads++; return target(); },
      updateAdminUser: async (input: { assignments?: { role: string }[] }) => {
        state.writes++; if (input.assignments) state.targetRoles = input.assignments.map(item => item.role); return target();
      },
      deleteUserWithRelatedData: async () => { state.writes++; return { name: "合成目标", emailHash: "synthetic", emailMasked: "s***" }; },
    },
  };
  const cache = new Map<string, unknown>();
  function load<T>(file: string): T {
    const absolute = path.resolve(root, file);
    if (cache.has(absolute)) return cache.get(absolute) as T;
    const mod = { exports: {} };
    cache.set(absolute, mod.exports);
    const code = ts.transpileModule(readFileSync(absolute, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const resolve = (spec: string): unknown => {
      if (spec in mocks) return mocks[spec];
      if (spec.startsWith("@/")) return load(path.join("src", spec.slice(2)) + ".ts");
      if (spec.startsWith(".")) return load(path.resolve(path.dirname(absolute), spec) + ".ts");
      return require(spec);
    };
    new Function("require", "module", "exports", code)(resolve, mod, mod.exports);
    return mod.exports as T;
  }
  function handler(kind: Kind): Handler {
    if (kind === "create") return load<Route>("src/app/api/me/clubs/[clubSlug]/contents/route.ts").POST;
    if (kind === "update") return load<Route>("src/app/api/me/clubs/[clubSlug]/contents/[id]/route.ts").PATCH;
    if (kind === "contacts") return load<Route>("src/app/api/admin/clubs/[clubSlug]/contacts/route.ts").PUT;
    if (kind === "users") return load<Route>("src/app/api/admin/users/[id]/route.ts").PATCH;
    return load<{ clubContentCommand: (action: string) => Handler }>("src/app/api/club-content-command.ts").clubContentCommand("publish");
  }
  function reader(): Reader {
    const actual = load<{ readBoundedJson?: Reader }>("src/app/api/club-error-response.ts").readBoundedJson;
    assert.equal(typeof actual, "function", "the shared bounded reader must exist");
    return actual!;
  }
  return { state, load, handler, reader };
}

const validHeaders = {
  origin: "https://synthetic.invalid", cookie: "competition_csrf_token=synthetic", "x-csrf-token": "synthetic",
};

test("club directory rejects unscoped actors and retains scoped and global visibility", async () => {
  for (const [role, scopes, status] of [
    ["student_user", [], 403], ["student_user", [clubSlug], 200],
    ["super_admin", [], 200], ["business_admin", [], 200],
  ] as const) {
    const f = fixture("active", role, [...scopes]);
    const response = await f.load<Route>("src/app/api/admin/clubs/route.ts").GET(
      new Request("https://synthetic.invalid/api/admin/clubs", { headers: validHeaders }), context());
    assert.equal(response.status, status, role);
    if (status === 200) assert.deepEqual((await response.json()).data.map((club: { slug: string }) => club.slug), [clubSlug]);
  }
});
const methods: Record<Kind, string> = { create: "POST", update: "PATCH", command: "POST", contacts: "PUT", users: "PATCH" };
const validBodies: Record<Kind, string> = {
  create: JSON.stringify({ contentType: "announcement", title: "合成公告", coverImage: "https://synthetic.invalid/cover.png", content: "合成正文" }),
  update: "{}", command: "{}", contacts: "[]", users: '{"status":"active"}',
};
function context(id = targetId): Context { return { params: Promise.resolve({ id, clubSlug }) }; }
function request(method: string, chunks: Uint8Array[], headers: Record<string, string> = {}, signal?: AbortSignal) {
  let pulls = 0;
  let cancellations = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[pulls++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancellations++; },
  }, { highWaterMark: 0 });
  const req = new Request("https://synthetic.invalid/api/synthetic", {
    method, body: stream, duplex: "half", signal, headers: { ...validHeaders, ...headers },
  } as RequestInit & { duplex: "half" });
  return { req, pulls: () => pulls, cancellations: () => cancellations };
}
function bytes(value: string) { return new TextEncoder().encode(value); }
function chunksOf(value: Uint8Array, size = 64 * 1024) {
  return Array.from({ length: Math.ceil(value.length / size) }, (_, index) => value.subarray(index * size, (index + 1) * size));
}
function statusIs(status: number) {
  return (error: unknown) => error instanceof Error && (error as Error & { status?: number }).status === status;
}
async function assertRouteLimit(kind: Kind) {
  const f = fixture();
  const tracked = request(methods[kind], chunksOf(bytes(validBodies[kind] + " ".repeat(limit + 128 * 1024))), { "content-length": "1" });
  const response = await f.handler(kind)(tracked.req, context());
  assert.equal(response.status, 413);
  assert.equal(f.state.writes, 0);
  assert.equal(tracked.cancellations(), 1);
  assert.ok(tracked.pulls() < 19, "stop pulling as soon as the actual byte limit is exceeded");
}

test("club contents POST rejects oversized streamed JSON before creating content", async () => { await assertRouteLimit("create"); });
test("club contents PATCH rejects oversized streamed JSON before updating content", async () => { await assertRouteLimit("update"); });
test("club command rejects oversized streamed JSON before executing the action", async () => { await assertRouteLimit("command"); });
test("club contacts PUT rejects oversized streamed JSON before replacing contacts", async () => { await assertRouteLimit("contacts"); });
test("users PATCH preserves 413 for oversized JSON before any user mutation", async () => { await assertRouteLimit("users"); });

test("users PATCH rejects oversized existing or requested role collections before mutation", async () => {
  const historical = fixture();
  historical.state.targetRoles = Array.from({ length: 1001 }, () => "student_user");
  const historyResponse = await historical.handler("users")(
    request("PATCH", [bytes('{"status":"active"}')]).req, context());
  assert.equal(historyResponse.status, 413);
  assert.equal((await historyResponse.json()).code, "COLLECTION_LIMIT_EXCEEDED");
  assert.equal(historical.state.writes, 0);

  const requested = fixture();
  const body = JSON.stringify({ roleAssignments: Array.from({ length: 1001 }, () => ({ role: "student_user" })) });
  const requestedResponse = await requested.handler("users")(request("PATCH", [bytes(body)]).req, context());
  assert.equal(requestedResponse.status, 422);
  assert.equal(requested.state.targetReads, 0);
  assert.equal(requested.state.writes, 0);
});

test("users PATCH can reduce an oversized historical role collection to a bounded result", async () => {
  const f = fixture();
  f.state.targetRoles = Array.from({ length: 1001 }, () => "student_user");
  const response = await f.handler("users")(
    request("PATCH", [bytes('{"roleAssignments":[{"role":"student_user"}]}')]).req, context());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).user.roleAssignments.length, 1);
  assert.equal(f.state.writes, 1);
});

test("bounded JSON counts actual chunks with absent or forged Content-Length and cancels overflow", async () => {
  const read = fixture().reader();
  for (const headers of [{}, { "content-length": "1" }, { "content-length": "not-a-length" }] as Record<string, string>[]) {
    const tracked = request("POST", chunksOf(bytes('"' + "a".repeat(limit + 128 * 1024) + '"')), headers);
    await assert.rejects(read(tracked.req), statusIs(413));
    assert.equal(tracked.cancellations(), 1);
    assert.ok(tracked.pulls() < 19);
  }
});

test("withdrawal accepts optional comments only after a complete body read", async () => {
  const f = fixture();
  const withdraw = f.load<Route>("src/app/api/applications/[id]/withdraw/route.ts").POST;
  const broken = request("POST", [bytes("{")], { "content-length": "5" });
  assert.equal((await withdraw(broken.req, context())).status, 400);
  assert.equal(f.state.targetReads, 0);
  assert.equal(f.state.writes, 0);
  for (const body of ["", "{", '{"comment":"撤回"}']) {
    assert.equal((await withdraw(request("POST", [bytes(body)]).req, context())).status, 200);
  }
  assert.equal(f.state.writes, 3);
});

test("bounded JSON rejects truncated inputs before club and user writes", async () => {
  for (const kind of ["create", "contacts", "users"] as const) {
    const f = fixture();
    const body = bytes(validBodies[kind]);
    const input = request(methods[kind], [body], { "content-length": String(body.length + 1) });
    assert.equal((await f.handler(kind)(input.req, context())).status, 400);
    assert.equal(f.state.writes, 0);
  }
});

test("hall and award readers keep distinct byte limits and reject incomplete streams", async () => {
  const f = fixture();
  const { readEnrollmentJson } = f.load<{ readEnrollmentJson: Reader }>("src/server/services/hall-of-fame-enrollment-service.ts");
  const { readOfficialAwardJson, readOfficialAwardBody } = f.load<{
    readOfficialAwardJson: Reader;
    readOfficialAwardBody: (req: Request, limit: number) => Promise<Buffer>;
  }>("src/app/api/official-awards-command.ts");
  for (const [read, cap, code] of [
    [readEnrollmentJson, 32_768, "PAYLOAD_TOO_LARGE"],
    [readOfficialAwardJson, 256 * 1024, "BODY_LIMIT"],
  ] as const) {
    const full = bytes("{}" + " ".repeat(cap - 2));
    const headers = { "content-type": "application/json" };
    assert.deepEqual(await read(request("POST", chunksOf(full), headers).req), {});
    const overflow = request("POST", [full, bytes(" ")], headers);
    await assert.rejects(read(overflow.req), { code });
    assert.equal(overflow.cancellations(), 1);
    await assert.rejects(read(request("POST", [bytes("{}")], { ...headers, "content-length": "3" }).req));
    const controller = new AbortController();
    controller.abort();
    const cancelled = request("POST", [full], headers, controller.signal);
    await assert.rejects(read(cancelled.req));
    assert.equal(cancelled.pulls(), 0);
  }
  const binary = Uint8Array.of(0, 255, 17, 89);
  assert.deepEqual(await readOfficialAwardBody(request("POST", chunksOf(binary, 1)).req, 4), Buffer.from(binary));
});

test("body-less notice clicks allow an empty stream and stop on the first supplied chunk", async () => {
  const { readBoundedBody } = fixture().load<{ readBoundedBody: (req: Request, limit: number) => Promise<Buffer | string> }>("src/lib/security/bounded-body.ts");
  assert.deepEqual(await readBoundedBody(request("POST", []).req, 0), Buffer.alloc(0));
  const tracked = request("POST", [bytes("{}"), bytes("ignored")]);
  assert.equal(await readBoundedBody(tracked.req, 0), "BODY_LIMIT");
  assert.equal(tracked.pulls(), 1);
  assert.equal(tracked.cancellations(), 1);
});

test("bounded JSON accepts exactly one MiB and rejects the next byte", async () => {
  const read = fixture().reader();
  const payload = '"' + "a".repeat(limit - 2) + '"';
  assert.equal((await read(request("POST", chunksOf(bytes(payload))).req) as string).length, limit - 2);
  await assert.rejects(read(request("POST", chunksOf(bytes(payload + " "))).req), statusIs(413));
});

test("bounded JSON decodes multibyte UTF-8 across chunks and rejects malformed UTF-8 and JSON", async () => {
  const read = fixture().reader();
  const encoded = bytes('{"value":"汉😀"}');
  assert.deepEqual(await read(request("POST", Array.from(encoded, byte => Uint8Array.of(byte))).req), { value: "汉😀" });
  await assert.rejects(read(request("POST", [Uint8Array.of(34, 255, 34)]).req), statusIs(400));
  await assert.rejects(read(request("POST", [bytes('{"invalid":')]).req), statusIs(400));
});

test("club contents POST accepts the existing 80000-character Unicode escaped body", async () => {
  const f = fixture();
  const payload = validBodies.create.replace("合成正文", "\\u6c49".repeat(80_000));
  assert.ok(bytes(payload).length > 256 * 1024 && bytes(payload).length < limit);
  const response = await f.handler("create")(request("POST", chunksOf(bytes(payload))).req, context());
  assert.equal(response.status, 201);
  assert.equal(f.state.writes, 1);
});

test("bounded JSON aborts pending reads with 408 and cancels the underlying stream", { timeout: 2000 }, async () => {
  const read = fixture().reader();
  const controller = new AbortController();
  let pulls = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(streamController) {
      if (++pulls === 1) streamController.enqueue(bytes('{"value":'));
      else queueMicrotask(() => controller.abort());
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 });
  const req = new Request("https://synthetic.invalid/api/synthetic", {
    method: "POST", body: stream, signal: controller.signal, duplex: "half",
  } as RequestInit & { duplex: "half" });
  await assert.rejects(read(req), statusIs(408));
  assert.equal(cancelled, true);
  assert.equal(stream.locked, false);
});

test("bounded JSON rejects an already aborted request without consuming body", async () => {
  const read = fixture().reader();
  const controller = new AbortController(); controller.abort();
  const tracked = request("POST", [bytes("{}")], {}, controller.signal);
  await assert.rejects(read(tracked.req), statusIs(408));
  assert.equal(tracked.pulls(), 0);
});

test("real JSON routes enforce auth origin CSRF and authorization-store failures before body or writes", async () => {
  for (const [mode, headers, status] of [
    ["anonymous", {}, 401], ["active", { origin: "https://attacker.invalid" }, 403],
    ["active", { "x-csrf-token": "wrong" }, 403], ["store-error", {}, 503],
  ] as [Mode, Record<string, string>, number][]) {
    const f = fixture(mode);
    for (const kind of Object.keys(methods) as Kind[]) {
      const tracked = request(methods[kind], [bytes(validBodies[kind])], headers);
      const response = await f.handler(kind)(tracked.req, context());
      assert.equal(response.status, status, `${kind}: ${mode}`);
      assert.equal(tracked.pulls(), 0, `${kind} must not read a denied request`);
      assert.equal(f.state.writes, 0);
    }
  }
});

test("club create commands contacts and users PATCH reject unprivileged actors before body", async () => {
  const f = fixture("active", "student_user");
  for (const kind of ["create", "command", "contacts", "users"] as Kind[]) {
    const tracked = request(methods[kind], [bytes(validBodies[kind])]);
    assert.equal((await f.handler(kind)(tracked.req, context())).status, 403);
    assert.equal(tracked.pulls(), 0);
    assert.equal(f.state.writes, 0);
  }
});

test("retired club command keeps 410 without consuming even oversized body", async () => {
  const f = fixture();
  const retired = f.load<{ clubContentCommand: (action: string) => Handler }>("src/app/api/club-content-command.ts").clubContentCommand("retired");
  const tracked = request("POST", [bytes(" ".repeat(limit + 1))]);
  const response = await retired(tracked.req, context());
  assert.equal(response.status, 410);
  assert.equal((await response.json()).code, "WORKFLOW_RETIRED");
  assert.equal(tracked.pulls(), 0);
  assert.equal(f.state.writes, 0);
});

async function assertDeleteDenied(mode: Mode, status: number) {
  const f = fixture(mode);
  const tracked = request("DELETE", [bytes("{}")]);
  const response = await f.load<Route>("src/app/api/admin/users/[id]/route.ts").DELETE(tracked.req, context());
  assert.equal(response.status, status);
  assert.equal(f.state.currentUserReads, 1, "DELETE must rebuild authorization from current persisted state");
  assert.equal(f.state.targetReads, 0);
  assert.equal(f.state.writes, 0);
  assert.equal(tracked.pulls(), 0);
}
test("users DELETE rejects revoked current grants before target lookup or deletion", async () => { await assertDeleteDenied("revoked", 403); });
test("users DELETE rejects disabled current users before target lookup or deletion", async () => { await assertDeleteDenied("disabled", 401); });
test("users DELETE returns 503 for current authorization-store failure without deletion", async () => { await assertDeleteDenied("store-error", 503); });

test("users DELETE preserves self-delete and protected-account denial under current authorization", async () => {
  const f = fixture("active", "security_admin");
  const remove = f.load<Route>("src/app/api/admin/users/[id]/route.ts").DELETE;
  const own = request("DELETE", [bytes("{}")]);
  assert.equal((await remove(own.req, context(actorId))).status, 400);
  assert.equal(f.state.targetReads, 0);
  f.state.targetRoles = ["super_admin"];
  const protectedRequest = request("DELETE", [bytes("{}")]);
  assert.equal((await remove(protectedRequest.req, context())).status, 403);
  assert.equal(f.state.writes, 0);
  assert.equal(own.pulls() + protectedRequest.pulls(), 0);
});

test("users DELETE accepts an active authorized actor without reading body", async () => {
  const f = fixture();
  const tracked = request("DELETE", [bytes("{}")]);
  const response = await f.load<Route>("src/app/api/admin/users/[id]/route.ts").DELETE(tracked.req, context());
  assert.equal(response.status, 200);
  assert.equal(f.state.currentUserReads, 1);
  assert.equal(f.state.writes, 1);
  assert.equal(tracked.pulls(), 0);
});
