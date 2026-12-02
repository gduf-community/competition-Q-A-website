import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import ts from "typescript";
import * as profiles from "@/lib/contracts/profiles";
import * as sanitize from "@/lib/security/text-sanitize";

function fixture(edit: boolean, options: { createError?: boolean; commitError?: boolean } = {}) {
  let images = 0, deletes = 0, writes = 0;
  let saved: Record<string, unknown> | undefined;
  const require = createRequire(import.meta.url);
  const mocks: Record<string, unknown> = {
    "@/lib/contracts/profiles": profiles,
    "@/lib/security/text-sanitize": sanitize,
    "@/lib/db/config": { isDatabaseConfigured: () => true },
    "@/lib/db/errors": { isMissingRelationError: () => false },
    "@/lib/server/observability": { reportEvent: async () => undefined },
    "@/lib/security/api-guard": {
      withApiGuard: async (request: Request, options: { auth: boolean; requireCurrentAuthorization: boolean; onError: (error: unknown) => Response }, handler: (ctx: unknown) => Promise<Response>) => {
        assert.equal(options.auth, true);
        assert.equal(options.requireCurrentAuthorization, true);
        try { return await handler({ request, sessionUser: { id: "synthetic-owner" } }); }
        catch (error) { return options.onError(error); }
      },
    },
    "@/lib/storage/public-url": { buildUploadPublicUrlFromKey: () => "/synthetic.png" },
    "@/server/repositories/competition-repository": { getCompetitionById: async () => ({ title: "合成比赛" }) },
    "@/server/services/award-image-service": {
      saveAwardImageVariants: async () => {
        images++;
        return { imageUrl: "synthetic-medium.webp", imageThumbUrl: "synthetic-thumb.webp", imageLargeUrl: "synthetic-large.webp" };
      },
      deleteAwardImageVariants: async () => { deletes++; },
    },
    "@/server/repositories/award-showcase-repository": {
      createAwardWithMembers: async (input: Record<string, unknown>) => {
        if (options.createError) throw new Error("synthetic database failure");
        writes++; saved = input;
        if (options.commitError) throw new Error("synthetic lost COMMIT acknowledgement");
        return { id: "synthetic-award" };
      },
      updateMyAwardLevel: async (_id: string, _owner: string, input: Record<string, unknown>) => { writes++; saved = input; return false; },
    },
  };
  const file = `src/app/api/me/award-certificates/${edit ? "[id]/" : ""}route.ts`;
  const js = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  const mod = { exports: {} as Record<string, (request: Request, ctx?: unknown) => Promise<Response>> };
  new Function("require", "module", "exports", js)((name: string) => mocks[name] ?? require(name), mod, mod.exports);
  return {
    counts: () => ({ images, deletes, writes }), saved: () => saved,
    async send(text: unknown, level: unknown = "金奖", year = 2026, memberIds: string[] = []) {
      const body = { awardScope: "国家级", awardLevel: level, awardYear: year, awardLevelText: text };
      if (edit) return mod.exports.PATCH(new Request("http://fixture.invalid", {
        method: "PATCH", body: JSON.stringify(body), headers: { "content-type": "application/json" },
      }), { params: Promise.resolve({ id: "synthetic-award" }) });
      const form = new FormData();
      form.set("competitionId", "synthetic-competition");
      form.set("file", new Blob(["synthetic-image"], { type: "image/png" }), "fixture.png");
      form.set("awardScope", body.awardScope); form.set("awardLevel", String(level)); form.set("awardYear", String(year));
      for (const memberId of memberIds) form.append("memberIds", memberId);
      if (text !== undefined) form.set("awardLevelText", text instanceof Blob ? text : String(text));
      return mod.exports.POST(new Request("http://fixture.invalid", { method: "POST", body: form }));
    },
  };
}

for (const edit of [false, true]) {
  test(`${edit ? "PATCH" : "POST"} sanitizes the award level like the display label`, async () => {
    for (const [raw, expected] of [[" 金\u0001奖 ", "金奖"], ["<金奖>", "＜金奖＞"], ["一等奖\n二等奖", "一等奖 二等奖"]] as const) {
      const route = fixture(edit), response = await route.send(undefined, raw);
      assert.equal(response.status, 200);
      assert.equal(route.saved()?.awardLevel, expected);
    }
    const empty = fixture(edit), response = await empty.send(undefined, "\u0001  ");
    assert.equal(response.status, 400);
    assert.deepEqual(empty.counts(), { images: 0, deletes: 0, writes: 0 });
  });

  test(`${edit ? "PATCH" : "POST"} validates award text before persistence and preserves distinct award facts`, async () => {
    for (const text of ["奖".repeat(119), "奖".repeat(120), "😀".repeat(60), "  原文\n展示  ", "", undefined]) {
      const route = fixture(edit), response = await route.send(text);
      assert.equal(response.status, 200);
      const expected = sanitize.sanitizeOptionalText(text ?? "", { allowNewline: false, emptyToNull: true }) ?? null;
      assert.equal(route.saved()?.awardLevelText, expected);
      assert.equal(route.saved()?.awardLevel, "金奖");
      if (edit) assert.deepEqual(await response.json(), { success: true, changed: false });
    }
    for (const text of ["奖".repeat(121), "😀".repeat(61)]) {
      const route = fixture(edit), response = await route.send(text);
      assert.equal(response.status, 400);
      assert.match((await response.json()).message, /120/);
      assert.deepEqual(route.counts(), { images: 0, deletes: 0, writes: 0 });
    }
    for (const [level, year] of [["特别贡献奖", 2026], ["优秀奖", 1900], ["入围", 2100]] as const) {
      const route = fixture(edit);
      assert.equal((await route.send(undefined, level, year)).status, 200);
      assert.equal(route.saved()?.awardLevel, level);
    }
    for (const [level, year] of [[" ", 2026], ["奖".repeat(121), 2026], ["金奖", 1899], ["金奖", 2101]] as const) {
      const route = fixture(edit);
      assert.equal((await route.send(undefined, level, year)).status, 400);
      assert.deepEqual(route.counts(), { images: 0, deletes: 0, writes: 0 });
    }
    const route = fixture(edit);
    assert.equal((await route.send(edit ? 123 : new Blob(["invalid"]))).status, 400);
    assert.deepEqual(route.counts(), { images: 0, deletes: 0, writes: 0 });
  });
}

test("POST validates members before storage and retains images when the database outcome is unknown", async () => {
  const memberId = "33333333-3333-4333-8333-333333333333";
  for (const members of [["not-a-uuid"], Array.from({ length: 21 }, (_, index) => `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`)]) {
    const invalid = fixture(false);
    assert.equal((await invalid.send(undefined, "金奖", 2026, members)).status, 400);
    assert.deepEqual(invalid.counts(), { images: 0, deletes: 0, writes: 0 });
  }

  const failing = fixture(false, { createError: true });
  const response = await failing.send(undefined, "金奖", 2026, [memberId]);
  assert.equal(response.status, 500);
  assert.deepEqual(failing.counts(), { images: 1, deletes: 0, writes: 0 });
});

test("POST never deletes images referenced by a commit whose acknowledgement was lost", async () => {
  const route = fixture(false, { commitError: true });
  assert.equal((await route.send(undefined)).status, 500);
  assert.equal(route.saved()?.imageUrl, "synthetic-medium.webp");
  assert.deepEqual(route.counts(), { images: 1, deletes: 0, writes: 1 });
});
