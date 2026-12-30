import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const questionId = "11111111-1111-4111-8111-111111111111";
const competitionId = "22222222-2222-4222-8222-222222222222";
const actorId = "33333333-3333-4333-8333-333333333333";
const otherId = "44444444-4444-4444-8444-444444444444";
type Route = { GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response>; POST(request: Request): Promise<Response> };

function load<T = Route>(file: string, dependencies: Record<string, unknown>) {
  const mod = { exports: {} };
  const code = ts.transpileModule(readFileSync(path.resolve(file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  new Function("require", "module", "exports", code)((name: string) => name in dependencies ? dependencies[name] : require(name), mod, mod.exports);
  return mod.exports as T;
}

test("public DTO cache isolates database namespaces even when publication counters match", async () => {
  let database = "postgres://fixture:synthetic-password@127.0.0.1/cache_a_test";
  let generation = "7:", loads = 0;
  const cache = new Map<string, unknown>(), keys: string[][] = [];
  const service = load<typeof import("@/server/services/public-portal-service")>("src/server/services/public-portal-service.ts", {
    "next/cache": { unstable_cache: (loader: () => Promise<unknown>, parts: string[]) => async () => {
      keys.push(parts);
      const key = JSON.stringify(parts);
      if (!cache.has(key)) cache.set(key, await loader());
      return cache.get(key);
    } },
    "@/lib/db/client": { getDb: () => ({ execute: async () => ({ rows: [{ generation }] }) }) },
    "@/lib/db/config": { isDemoDataEnabled: () => false, assertDatabaseUrl: () => database },
  });
  const read = () => service.getCachedPublicPortalResource("hall-of-fame", {}, async () => {
    loads++; return { source: new URL(database).pathname };
  });
  assert.deepEqual(await read(), { source: "/cache_a_test" });
  assert.deepEqual(await read(), { source: "/cache_a_test" });
  assert.equal(loads, 1);
  database = database.replace("cache_a_test", "cache_b_test");
  assert.deepEqual(await read(), { source: "/cache_b_test" });
  assert.equal(loads, 2);
  generation = "8:";
  await read();
  assert.equal(loads, 3);
  await service.getCachedPublicPortalResource("homepage", {}, async () => ({}));
  assert.ok(keys.every(parts => parts[0] !== "public-api-v4"));
  assert.ok(keys.every(parts => !JSON.stringify(parts).includes("synthetic-password")));
});

function detailFixture() {
  const state = { hidden: false, legacyReads: 0, pageReads: 0, parentQuestion: questionId, parentAnswer: null as string | null };
  const route = load("src/app/api/questions/[id]/route.ts", {
    "@/lib/security/api-guard": { withApiGuard: async (_request: Request, _options: unknown, handler: (context: unknown) => Promise<Response>) => handler({ sessionUser: { id: actorId } }) },
    "@/server/permissions/qa-permissions": { assertCanModerateQA: () => { throw Error("denied"); }, assertCanAcceptAnswer: () => {} },
    "@/server/repositories/competition-repository": { getCompetitionById: async () => ({ id: competitionId, status: "upcoming" }) },
    "@/server/repositories/question-repository": { getQuestionById: async () => ({ id: questionId, authorId: actorId, competitionId, status: state.hidden ? "hidden" : "open" }) },
    "@/server/repositories/answer-repository": {
      getAnswerById: async () => ({ id: otherId, questionId: state.parentQuestion }),
      listAnswersByQuestion: async () => { state.legacyReads++; return []; },
      listAnswerPage: async () => { state.pageReads++; return { answers: [], total: 100, page: 1, pageSize: 20, hasMore: true }; },
    },
    "@/server/repositories/question-comment-repository": {
      getCommentById: async () => ({ id: otherId, questionId: state.parentQuestion, answerId: state.parentAnswer }),
      listCommentsByQuestion: async () => { state.legacyReads++; return []; },
      listCommentPage: async () => { state.pageReads++; return { comments: [], replyCounts: {}, total: 500, page: 1, pageSize: 20, hasMore: true }; },
      countCommentsByAnswer: async () => ({}),
    },
  });
  const read = (query: string) => route.GET(new Request(`https://example.invalid/api/questions/${questionId}?competitionId=${competitionId}&${query}`), { params: Promise.resolve({ id: questionId }) });
  return { state, read };
}

test("paged detail opts in explicitly and retains hidden, parent, and answer scope checks", async () => {
  const fixture = detailFixture();
  const page = await fixture.read("paged=1");
  assert.equal(page.status, 200);
  assert.equal((await page.json()).pagination.answers.total, 100);
  assert.equal(fixture.state.pageReads, 2); assert.equal(fixture.state.legacyReads, 0);
  assert.equal((await fixture.read("")).status, 200);
  assert.equal(fixture.state.legacyReads, 2);
  for (const query of ["paged=1&answerPage=0", "paged=1&answerPage=1&answerPage=2", "paged=1&commentPageSize=51", "paged=1&unknown=1"]) {
    assert.equal((await fixture.read(query)).status, 400);
  }
  fixture.state.hidden = true;
  assert.equal((await fixture.read("paged=1")).status, 404);
  fixture.state.hidden = false; fixture.state.parentQuestion = otherId;
  assert.equal((await fixture.read(`paged=1&commentParentId=${otherId}`)).status, 404);
  assert.equal((await fixture.read(`paged=1&commentAnswerId=${otherId}`)).status, 404);
  fixture.state.parentQuestion = questionId; fixture.state.parentAnswer = otherId;
  assert.equal((await fixture.read(`paged=1&commentParentId=${otherId}`)).status, 404);
});

test("notice read snapshots name their actor and stale conditional writes never mark the new account", async () => {
  let writes = 0;
  const route = load("src/app/api/me/notices/read/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/security/api-guard": { withApiGuard: async (request: Request, _options: unknown, handler: (context: unknown) => Promise<Response>) => handler({ request, sessionUser: { id: actorId } }) },
    "@/server/repositories/notice-read-repository": { listReadNoticeIds: async () => [questionId], markNoticeIdsRead: async () => { writes++; } },
  });
  const snapshot = await route.GET(new Request("https://example.invalid/api/me/notices/read"), { params: Promise.resolve({ id: questionId }) });
  assert.deepEqual(await snapshot.json(), { noticeIds: [questionId], userId: actorId });
  const write = (expectedUserId?: string) => route.POST(new Request("https://example.invalid/api/me/notices/read", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ noticeIds: [questionId], expectedUserId }),
  }));
  assert.equal((await write(otherId)).status, 409); assert.equal(writes, 0);
  assert.equal((await write(actorId)).status, 200); assert.equal(writes, 1);
  assert.equal((await write()).status, 200); assert.equal(writes, 2);
});
