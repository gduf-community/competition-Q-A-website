import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import type { SessionUser } from "../../src/lib/auth/session";

const require = createRequire(path.join(process.cwd(), "package.json"));
const ownerId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
function actor(overrides: Partial<SessionUser> = {}): SessionUser {
  return { id: ownerId, name: "synthetic", role: "student_user", roles: ["student_user"],
    scopedCompetitionIds: [], scopedClubSlugs: [], source: "authjs", sessionVersion: 3,
    sessionExpiresAt: Date.now() + 60_000, ...overrides };
}
function fixture(initial = actor()) {
  const state = {
    initial, current: initial, sessionReads: 0, reads: 0, heads: 0, saves: 0, registrationAllowed: false,
    references: [] as { owner: string | null }[], publicVersion: null as string | null,
    afterRead: () => {}, afterParse: () => {}, afterReferences: () => {}, authorizationUnavailable: false,
    fields: new Map<string, string>([["scope", "avatar"]]),
  };
  const dependencies: Record<string, unknown> = {
    "@/lib/security/upload-transport": { withUploadTransport: async (_r: Request, handler: () => Promise<Response>) => handler() },
    "@/lib/auth/session": {
      getSessionUser: async (options: { requireCurrentAuthorization?: boolean }) => {
        assert.equal(options.requireCurrentAuthorization, true);
        if (state.authorizationUnavailable) throw new Error("SyntheticAuthorizationFailure");
        return state.sessionReads++ === 0 ? state.initial : state.current;
      },
    },
    "@/lib/server/observability": { reportEvent: async () => {}, reportApiError: async () => {} },
    "@/lib/security/rate-limit": { enforceRateLimit: async () => {}, resolveRateLimitClientKey: () => "fixture",
      RateLimitExceededError: class extends Error {}, RateLimitConfigurationError: class extends Error {} },
    "@/lib/security/security-event": { resolveClientIp: () => "203.0.113.1" },
    "@/server/repositories/application-repository": { canUserDownloadRegistrationAttachment: async () => state.registrationAllowed },
    "@/server/services/public-asset-service": {
      getPublicAssetVersion: async () => state.publicVersion,
      getAssetReferences: async () => { state.afterReferences(); return state.references; },
    },
    "@/lib/storage/storage-driver": {
      readUploadedFile: async () => { state.reads++; state.afterRead(); return png; },
      headUploadedFile: async () => { state.heads++; state.afterRead(); return {
        sizeBytes: png.length, mimeType: "image/png", etag: "synthetic", lastModified: new Date(0),
      }; },
      saveUploadedFile: async () => { state.saves++; return { storageKey: "synthetic", publicUrl: "synthetic" }; },
    },
    "@/lib/storage/multipart-upload": {
      acquireUploadSlot: () => () => {}, uploadTimeoutMs: () => 60_000, MultipartUploadError: class extends Error {},
      parsePrivateMultipart: async () => { state.afterParse(); return { fields: state.fields, cleanup: async () => {}, files: [
        { name: "synthetic.png", type: "image/png", size: png.length, arrayBuffer: async () => Uint8Array.from(png).buffer },
      ] }; },
    },
  };
  const cache = new Map<string, unknown>();
  function load(file: string): unknown {
    if (cache.has(file)) return cache.get(file);
    const mod = { exports: {} };
    cache.set(file, mod.exports);
    const source = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
    } }).outputText;
    const resolve = (name: string): unknown => {
      if (name in dependencies) return dependencies[name];
      if (name.startsWith("@/")) return load(path.resolve("src", name.slice(2)) + ".ts");
      if (name.startsWith(".")) return load(path.resolve(path.dirname(file), name) + ".ts");
      return require(name);
    };
    new Function("require", "module", "exports", source)(resolve, mod, mod.exports);
    return mod.exports;
  }
  const route = load(path.resolve("src/app/api/uploads/route.ts")) as {
    GET: (request: Request) => Promise<Response>; HEAD: (request: Request) => Promise<Response>; POST: (request: Request) => Promise<Response>;
  };
  return { state, route, get: (key: string, head = false) => route[head ? "HEAD" : "GET"](
    new Request("http://fixture.invalid/api/uploads?key=" + encodeURIComponent(key), { method: head ? "HEAD" : "GET" })),
  post: () => route.POST(new Request("http://fixture.invalid/api/uploads", { method: "POST", headers: {
    origin: "http://fixture.invalid", cookie: "competition_csrf_token=synthetic", "x-csrf-token": "synthetic",
  } })) };
}

test("private user scopes deny non-user buckets and other owners before storage", async () => {
  for (const scope of ["avatar", "experience_cover"]) {
    for (const bucket of ["common", "foreign-user", `user-${otherId}`]) {
      const f = fixture();
      assert.equal((await f.get(`uploads/private/${scope}/${bucket}/a.png`)).status, 403, `${scope}/${bucket}`);
      assert.equal(f.state.reads, 0);
    }
    for (const role of ["student_user", "super_admin"] as const) {
      const f = fixture(actor({ role, roles: [role] }));
      assert.equal((await f.get(`uploads/${scope}/user-${ownerId}/a.png`)).status, 200);
      assert.equal(f.state.reads, 1);
    }
    const admin = fixture(actor({ role: "security_admin", roles: ["security_admin"] }));
    assert.equal((await admin.get(`uploads/private/${scope}/user-${otherId}/a.png`)).status, 200);
  }
});

test("private award readers require live references and competition scope even for admins", async () => {
  for (const role of ["student_user", "competition_admin", "super_admin", "analytics_viewer", "security_admin", "supervisor"] as const) {
    for (const bucket of ["event-a", "event-b"]) {
      for (const referenced of [false, true]) {
        const f = fixture(actor({ role, roles: [role], scopedCompetitionIds: ["event-a"] }));
        f.state.references = referenced ? [{ owner: otherId }] : [];
        const allowed = referenced && role !== "student_user" && (role !== "competition_admin" || bucket === "event-a");
        assert.equal((await f.get(`uploads/private/award/${bucket}/a.png`)).status, allowed ? 200 : 403, `${role}/${bucket}/${referenced}`);
        assert.equal(f.state.reads, allowed ? 1 : 0);
      }
    }
  }
  const owner = fixture(); owner.state.references = [{ owner: ownerId }];
  assert.equal((await owner.get("uploads/award/event-b/a.png")).status, 200);
});

test("private scope matrix preserves registration grants, club drafts, content roles and raw HTML denial", async () => {
  const cases: [string, SessionUser, boolean, number][] = [
    ["registration/user-x/a.png", actor(), false, 403],
    ["registration/user-x/a.png", actor(), true, 200],
    ["club/club-a/a.png", actor({ scopedClubSlugs: ["club-a"] }), false, 200],
    ["club/club-b/a.png", actor({ scopedClubSlugs: ["club-a"] }), false, 403],
    ["club/club-a/a.png", actor({ role: "business_admin", roles: ["business_admin"] }), false, 403],
    ["club/club-a/a.png", actor({ roles: ["student_user", "super_admin"] }), false, 200],
    ["competition/event-a/a.png", actor({ role: "competition_admin", roles: ["competition_admin"], scopedCompetitionIds: ["event-a"] }), false, 200],
    ["competition/event-b/a.png", actor({ role: "competition_admin", roles: ["competition_admin"], scopedCompetitionIds: ["event-a"] }), false, 403],
    ["notice/event-a/a.png", actor({ roles: ["student_user", "competition_admin"], scopedCompetitionIds: ["event-a"] }), false, 200],
    ["notice/event-a/a.png", actor({ role: "supervisor", roles: ["supervisor"] }), false, 403],
    ["rich_text/club-a/a.html", actor({ role: "super_admin", roles: ["super_admin"] }), false, 403],
  ];
  for (const [key, user, registrationAllowed, status] of cases) {
    const f = fixture(user); f.state.registrationAllowed = registrationAllowed;
    assert.equal((await f.get("uploads/private/" + key)).status, status, key);
    assert.equal(f.state.reads, status === 200 ? 1 : 0);
  }
  const anonymous = fixture(actor({ id: undefined, source: "anonymous" }));
  assert.equal((await anonymous.get(`uploads/private/avatar/user-${ownerId}/a.png`)).status, 401);
  assert.equal(anonymous.state.reads, 0);
});

test("private reads reauthorize after storage and withhold bytes on revocation or reference removal", async () => {
  for (const key of ["club/club-a/a.png", "competition/event-a/a.png", "notice/event-a/a.png", "award/event-a/a.png",
    "registration/user-x/a.png", `avatar/user-${otherId}/a.png`, `experience_cover/user-${otherId}/a.png`]) {
    const initial = actor({ role: "super_admin", roles: ["super_admin"], scopedClubSlugs: ["club-a"] });
    const f = fixture(initial); f.state.registrationAllowed = true; f.state.references = [{ owner: otherId }];
    f.state.afterRead = () => { f.state.current = actor(); f.state.references = []; f.state.registrationAllowed = false; };
    const response = await f.get("uploads/private/" + key);
    assert.equal(response.status, 403, key); assert.equal(f.state.reads, 1);
    assert.notEqual(Buffer.compare(Buffer.from(await response.arrayBuffer()), png), 0);
  }
});

test("private HEAD and GET never cache and fail closed when current session expires or refresh fails", async () => {
  for (const head of [false, true]) {
    const f = fixture(); const key = `uploads/private/avatar/user-${ownerId}/a.png`;
    const response = await f.get(key, head);
    assert.equal(response.status, 200); assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    if (head) {
      assert.equal((await response.arrayBuffer()).byteLength, 0);
      assert.equal(response.headers.get("content-length"), String(png.length));
      assert.equal(f.state.reads, 0); assert.equal(f.state.heads, 1);
    }
    f.state.afterRead = () => { f.state.current = actor({ id: undefined, source: "anonymous" }); };
    assert.equal((await f.get(key, head)).status, 403);
    f.state.current = actor(); f.state.afterRead = () => { f.state.authorizationUnavailable = true; };
    assert.equal((await f.get(key, head)).status, 503);
  }
});

test("legacy public reads retain live version checks and never grant access from directory alone", async () => {
  const key = "uploads/public/club/club-a/a.png";
  const f = fixture(actor({ id: undefined, source: "anonymous" })); f.state.publicVersion = "a".repeat(64);
  assert.equal((await f.get(key)).status, 200); assert.equal(f.state.sessionReads, 0);
  f.state.afterRead = () => { f.state.publicVersion = null; };
  assert.equal((await f.get(key)).status, 404);
  assert.equal((await f.get(key)).status, 401);
});

test("uploads reject expired session timestamps and fail closed on post-parse authorization failure", async () => {
  const key = `uploads/private/avatar/user-${ownerId}/a.png`;
  for (const sessionExpiresAt of [undefined, 0, Date.now() - 1]) {
    const before = fixture(actor({ sessionExpiresAt }));
    assert.equal((await before.get(key)).status, 403); assert.equal(before.state.reads, 0);
    const during = fixture(); during.state.afterRead = () => { during.state.current = actor({ sessionExpiresAt }); };
    assert.equal((await during.get(key)).status, 403); assert.equal(during.state.reads, 1);
    const upload = fixture(); upload.state.afterParse = () => { upload.state.current = actor({ sessionExpiresAt }); };
    assert.equal((await upload.post()).status, 401); assert.equal(upload.state.saves, 0);
  }
  const unavailable = fixture(); unavailable.state.afterParse = () => { unavailable.state.authorizationUnavailable = true; };
  assert.equal((await unavailable.post()).status, 503); assert.equal(unavailable.state.saves, 0);
  const duringReference = fixture(); duringReference.state.references = [{ owner: ownerId }];
  duringReference.state.afterRead = () => {
    duringReference.state.afterReferences = () => { duringReference.state.current.sessionExpiresAt = Date.now() - 1; };
  };
  assert.equal((await duringReference.get("uploads/private/award/event-a/a.png")).status, 403);
});

test("upload reads use the canonical parser for configured and legacy namespaces", async () => {
  const previous = process.env.S3_OBJECT_PREFIX; process.env.S3_OBJECT_PREFIX = "school-files";
  try {
    for (const prefix of ["school-files", "uploads"]) {
      const f = fixture();
      assert.equal((await f.get(`${prefix}/private/avatar/user-${ownerId}/a.png`)).status, 200);
    }
    for (const key of [`other-prefix/private/avatar/user-${ownerId}/a.png`, "uploads/private/avatar/../common/a.png", "uploads/private/unknown/common/a.png"]) {
      const f = fixture(); assert.equal((await f.get(key)).status, 400); assert.equal(f.state.reads, 0);
    }
  } finally { if (previous === undefined) delete process.env.S3_OBJECT_PREFIX; else process.env.S3_OBJECT_PREFIX = previous; }
});

test("upload writes preserve secondary competition roles and reauthorize after multipart parsing", async () => {
  const secondary = actor({ roles: ["student_user", "competition_admin"], scopedCompetitionIds: ["event-a"] });
  const f = fixture(secondary); f.state.fields = new Map([["scope", "competition"], ["competitionId", "event-a"]]);
  assert.equal((await f.post()).status, 201); assert.equal(f.state.saves, 1);
  for (const scope of ["competition", "notice", "club"]) {
    const g = fixture(actor({ role: "super_admin", roles: ["super_admin"] }));
    g.state.fields = new Map([["scope", scope], ["competitionId", "event-a"], ["clubSlug", "club-a"]]);
    g.state.afterParse = () => { g.state.current = actor(); };
    assert.equal((await g.post()).status, 403, scope); assert.equal(g.state.saves, 0);
  }
  const expired = fixture(); expired.state.afterParse = () => { expired.state.current = actor({ id: undefined, source: "anonymous" }); };
  assert.equal((await expired.post()).status, 401); assert.equal(expired.state.saves, 0);
});

test("generic uploads keep unsupported scopes and mismatched club aliases closed", async () => {
  for (const scope of ["registration", "award", "experience_cover", "rich_text"]) {
    const f = fixture(); f.state.fields.set("scope", scope);
    assert.equal((await f.post()).status, 400); assert.equal(f.state.saves, 0);
  }
  const f = fixture(); f.state.fields = new Map([["scope", "club"], ["clubSlug", "club-a"], ["clubId", "club-b"]]);
  assert.equal((await f.post()).status, 400); assert.equal(f.state.saves, 0);
});
