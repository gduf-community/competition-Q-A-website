import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { PgDialect } from "drizzle-orm/pg-core";
import * as contracts from "@/lib/contracts/award-gallery";
import * as cursors from "@/server/repositories/award-gallery-cursor";
import { buildAwardImageSources } from "@/server/repositories/award-showcase-repository";

const require = createRequire(import.meta.url);
const dialect = new PgDialect();
const competitionId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const scope = { year: 2030, competitionId };
function evaluate(file: string, dependencies: Record<string, unknown>) {
  const sandboxModule = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { module: sandboxModule, exports: sandboxModule.exports, Buffer, Response, Request, URL, performance, Map, Set, Number, Date, Error,
    require: (name: string) => name in dependencies ? dependencies[name] : require(name) });
  return sandboxModule.exports;
}
function repository(batches: object[][], demo = false) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const memberReads: string[][] = [];
  const api = evaluate("src/server/repositories/award-gallery-repository.ts", {
    "@/lib/db/client": { getDb: () => ({ execute: async (statement: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      queries.push(dialect.sqlToQuery(statement));
      return { rows: batches.shift() ?? [] };
    } }) },
    "@/lib/db/config": { isDemoDataEnabled: () => demo },
    "@/lib/storage/public-url": { normalizeUploadPublicUrl: (value: string) => value },
    "@/lib/contracts/award-gallery": contracts,
    "./award-gallery-cursor": cursors,
    "./award-showcase-repository": { buildAwardImageSources, listMemberNamesByAwardIds: async (ids: string[], options: { onlyVerified: boolean }) => {
      assert.equal(options.onlyVerified, true); memberReads.push(ids); return new Map(ids.map(id => [id, ["合成获奖成员"]]));
    } },
  }) as typeof import("@/server/repositories/award-gallery-repository");
  return { api, queries, memberReads };
}
const summary = { ...scope, competitionTitle: "当前合成比赛", level: "一等奖", certificateCount: "25" };
const row = (index: number) => ({ id: `${index.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`, userName: "合成上传者", competitionTitle: "历史名称", awardLevel: "一等奖", awardScope: "国家级", level: "一等奖", imageUrl: "/synthetic.png", displayOrder: 0, createdAt: "2030-01-01T00:00:00.000001Z", reviewComment: "private-marker", email: "private-marker" });

test("cursor validates scope, bounded limit, date and direction before database access", () => {
  assert.equal(cursors.parseAwardPage(scope).limit, 24);
  for (const limit of ["0", "25", "999", "1.5", "-1", "", "01"]) assert.throws(() => cursors.parseAwardPage({ ...scope, limit }));
  const { level, displayOrder, createdAt, id } = row(1);
  const cursor = { version: 2 as const, ...scope, direction: "after" as const, level, displayOrder, createdAt, id };
  const encoded = cursors.encodeAwardCursor(cursor);
  assert.equal(cursors.parseAwardPage({ ...scope, cursor: encoded }).cursor?.createdAt, row(1).createdAt);
  assert.equal(cursors.parseAwardPage({ ...scope, cursor: encoded }).cursor?.level, row(1).level);
  const oldCursor = Buffer.from(JSON.stringify({ ...cursor, version: 1 })).toString("base64url");
  assert.throws(() => cursors.parseAwardPage({ ...scope, cursor: oldCursor }));
  const longLevel = "\u0001".repeat(120);
  const longCursor = cursors.encodeAwardCursor({ ...cursor, level: longLevel });
  assert.equal(cursors.parseAwardPage({ ...scope, cursor: longCursor }).cursor?.level, longLevel);
  assert.throws(() => cursors.parseAwardPage({ ...scope, cursor: cursors.encodeAwardCursor({ ...cursor, level: "甲".repeat(121) }) }));
  for (const c of ["", "%%%", cursors.encodeAwardCursor({ ...cursor, year: 2029 }), cursors.encodeAwardCursor({ ...cursor, competitionId: otherId }), cursors.encodeAwardCursor({ ...cursor, createdAt: "2030-02-30T00:00:00.000001Z" })]) assert.throws(() => cursors.parseAwardPage({ ...scope, cursor: c }));
  assert.equal(cursors.parseAwardPage({ ...scope, page: "2" }).page, 2);
  for (const page of ["0", "01", "1.5", "-1", "", "10001", "abc"]) assert.throws(() => cursors.parseAwardPage({ ...scope, page }));
  assert.throws(() => cursors.parseAwardPage({ ...scope, page: "2", cursor: encoded }));
  // v3 carries structured scope; v2 links remain readable without it.
  const structured = { ...cursor, version: 3 as const, scope: "国家级" };
  const structuredCursor = cursors.parseAwardPage({ ...scope, cursor: cursors.encodeAwardCursor(structured) }).cursor;
  assert.equal(structuredCursor?.version, 3); assert.equal(structuredCursor?.scope, "国家级");
  assert.throws(() => cursors.parseAwardPage({ ...scope, cursor: cursors.encodeAwardCursor({ ...cursor, version: 3 }) }));
  assert.throws(() => cursors.parseAwardPage({ ...scope, cursor: cursors.encodeAwardCursor({ ...structured, scope: "甲".repeat(121) }) }));
  assert.deepEqual(contracts.parseAwardLevelFilters([]), []);
  assert.deepEqual(contracts.parseAwardLevelFilters(["一等奖", " 二等奖 ", "一等奖"]), ["一等奖", "二等奖"]);
  for (const invalid of [[""], ["  "], ["\0"], ["甲".repeat(121)], Array(101).fill("一等奖")]) assert.equal(contracts.parseAwardLevelFilters(invalid), null);
  assert.equal(contracts.parseAwardLevelFilters(Array.from({ length: 100 }, (_, index) => `等级${index}`))?.length, 100);
  assert.equal(contracts.awardScopeRank("世界级"), 0);
  assert.equal(contracts.awardScopeRank("院级"), 6);
  assert.equal(contracts.awardScopeRank("其他"), contracts.OTHER_AWARD_RANK);
  assert.equal(contracts.awardScopeRank("", "国家级一等奖"), 2);
});
test("A/B aggregate only, same-name IDs remain separate, level totals normalize counts", async () => {
  const { api, queries } = repository([[summary, { ...summary, competitionId: otherId, certificateCount: "1" }], [summary]]);
  const a = await api.listAwardYearSummaries();
  assert.equal(a.totals.certificateCount, 26); assert.equal(a.totals.competitionCount, 2);
  const b = await api.listAwardCompetitionsByYear(2030);
  assert.equal(b?.certificateCount, 25);
  for (const query of queries) { assert.match(query.sql, /GROUP BY/); assert.match(query.sql, /a.status = 'approved'/); assert.doesNotMatch(query.sql, /image_url|u.name|show_on_homepage/); assert.match(query.sql, /coalesce\(a\.award_year, c\.competition_year\)/); }
  assert.match(queries[1].sql, /coalesce\(a\.award_year, c\.competition_year\) = \$\d+/);
  assert.deepEqual(queries[1].params, [2030]);
});
test("page resolves at most 24 members and excludes lookahead/private fields", async () => {
  const { api, queries, memberReads } = repository([[summary], Array.from({ length: 25 }, (_, i) => row(i + 1))]);
  const data = await api.listAwardsByCompetition(scope);
  assert.equal(data?.certificateCount, 25); assert.equal(data?.awards.length, 24);
  assert.equal(memberReads[0].length, 24);
  assert.equal(data?.awards[0].memberNames[0], "合成获奖成员");
  assert.equal(data?.competitionTitle, "当前合成比赛"); assert.equal(data?.awards[0].competitionTitle, "历史名称");
  assert.equal(data?.page.previousCursor, null); assert.ok(data?.page.nextCursor);
  assert.doesNotMatch(JSON.stringify(data), /private-marker|displayOrder|createdAt/);
  const next = JSON.parse(Buffer.from(data!.page.nextCursor!, "base64url").toString("utf8"));
  assert.equal(next.version, 3); assert.equal(next.scope, "国家级");
  assert.match(queries[1].sql, /a.id ASC LIMIT/); assert.deepEqual(queries[1].params.slice(-2), [25, 0]);
  assert.match(queries[1].sql, /coalesce\(a\.award_year, c\.competition_year\) = \$\d+/);
  assert.match(queries[1].sql, /a\.award_scope/);
  assert.match(queries[1].sql, /btrim\(a\.award_scope\) = \$\d+/);
  assert.deepEqual(queries[0].params, [2030, competitionId]);
  assert.match(queries[0].sql, /coalesce\(a\.award_year, c\.competition_year\) = \$\d+/);
  assert.doesNotMatch(queries[0].sql, /normalized\.level/);
});
test("structured scope ranks certificates and legacy v2 cursors keep text fallback", async () => {
  const structured = cursors.encodeAwardCursor({ version: 3, ...scope, direction: "after", ...row(2), scope: "省级" });
  const legacy = cursors.encodeAwardCursor({ version: 2, ...scope, direction: "after", ...row(2), level: "国家级一等奖" });
  const first = repository([[summary], [row(3)]]);
  await first.api.listAwardsByCompetition({ ...scope, cursor: structured });
  assert.match(first.queries[1].sql, /ranks\.scope ASC/);
  // The boundary tuple is (grade, scope, level, display_order): 省级 must rank after 国家级.
  assert.ok(first.queries[1].params.includes(3));
  const second = repository([[summary], [row(3)]]);
  await second.api.listAwardsByCompetition({ ...scope, cursor: legacy });
  assert.ok(second.queries[1].params.includes(2));
});
test("level filters narrow the page query and keep full level totals", async () => {
  const { api, queries } = repository([[summary], [row(1)]]);
  const data = await api.listAwardsByCompetition({ ...scope, levels: ["一等奖"] });
  assert.match(queries[1].sql, /normalized\.level = ANY\(\$\d+::text\[\]\)/);
  assert.ok(queries[1].params.some(param => Array.isArray(param) && param[0] === "一等奖"));
  assert.equal(data?.certificateCount, 25);
  // The repository is evaluated in a VM realm, so compare serialized data rather than cross-realm prototypes.
  assert.deepEqual(JSON.parse(JSON.stringify(data?.levels)), [{ level: "一等奖", certificateCount: 25 }]);
});
test("excluded levels remain representable beyond the include filter cap", async () => {
  const twoLevels = [{ ...summary, certificateCount: "25" }, { ...summary, level: "二等奖", certificateCount: "5" }];
  const { api, queries } = repository([twoLevels, [row(1)]]);
  const data = await api.listAwardsByCompetition({ ...scope, excludeLevels: ["二等奖"], page: "1" });
  assert.match(queries[1].sql, /normalized\.level <> ALL\(\$\d+::text\[\]\)/);
  assert.ok(queries[1].params.some(param => Array.isArray(param) && param[0] === "二等奖"));
  assert.equal(data?.certificateCount, 30);
  assert.equal(data?.page.pageCount, 2);
  const summaryData = JSON.parse(JSON.stringify(data?.levels));
  assert.deepEqual(summaryData.map((level: { level: string; certificateCount: number }) => [level.level, level.certificateCount]), [["一等奖", 25], ["二等奖", 5]]);
});
test("backward cursor reverses SQL order then returns canonical ordering", async () => {
  const cursor = cursors.encodeAwardCursor({ version: 2, ...scope, direction: "before", ...row(25) });
  const { api, queries } = repository([[summary], [row(24), row(23), row(22)]]);
  const data = await api.listAwardsByCompetition({ ...scope, cursor, limit: "2" });
  assert.deepEqual(Array.from(data!.awards, a => a.id), [row(23).id, row(24).id]);
  assert.match(queries[1].sql, /a.display_order DESC, a.created_at ASC, a.id DESC/);
  assert.ok(data?.page.previousCursor); assert.ok(data?.page.nextCursor);
});
test("numbered page navigation offsets and reports page bounds", async () => {
  const { api, queries } = repository([[summary], [row(25)]]);
  const data = await api.listAwardsByCompetition({ ...scope, page: "2" });
  assert.match(queries[1].sql, /LIMIT \$\d+\s+OFFSET \$\d+/);
  assert.deepEqual(queries[1].params.slice(-2), [25, 24]);
  assert.equal(data?.page.pageNumber, 2); assert.equal(data?.page.pageCount, 2);
  assert.equal(data?.page.nextCursor, null); assert.ok(data?.page.previousCursor);
  await assert.rejects(api.listAwardsByCompetition({ ...scope, page: "2", cursor: "x" }));
});
test("final current qualification removes withdrawn metadata and refreshes full totals", async () => {
  const { api } = repository([[{ ...summary, certificateCount: "1" }], [{ id: row(2).id }]]);
  const data = await api.finalizeAwardCompetitionPage({ ...scope, competitionTitle: "旧名称", certificateCount: 2, levels: [], awards: [row(1), row(2)].map(r => ({ ...r, memberNames: [] })), page: { limit: 24, nextCursor: null, previousCursor: null, pageNumber: null, pageCount: null } });
  assert.equal(data?.awards.length, 1); assert.equal(data?.awards[0].id, row(2).id); assert.equal(data?.certificateCount, 1);
});
test("empty is distinct from missing configuration and query failure", async () => {
  assert.equal((await repository([[]]).api.listAwardYearSummaries()).totals.yearCount, 0);
  assert.equal(await repository([[]]).api.listAwardsByCompetition(scope), null);
  await assert.rejects(repository([], true).api.listAwardYearSummaries());
  await assert.rejects(repository([[{ ...summary, certificateCount: "bad" }]]).api.listAwardYearSummaries());
});
test("HTTP rejects malformed/duplicate/cross-scope pagination with guard intact", async () => {
  let reads = 0; let guards = 0; let assets = 0;
  const route = evaluate("src/app/api/awards/years/[year]/[competitionId]/route.ts", {
    "@/lib/security/api-guard": { withApiGuard: async (_r: Request, _o: object, handler: () => Promise<Response>) => { guards++; return handler(); } },
    "@/lib/contracts/award-gallery": contracts,
    "@/server/repositories/award-gallery-cursor": cursors,
    "@/server/repositories/award-gallery-repository": { listAwardsByCompetition: async () => { reads++; return null; } },
    "@/server/services/public-asset-service": { resolvePublicAssetUrls: async () => { assets++; } },
  }) as { GET: (r: Request, p: { params: Promise<{ year: string; competitionId: string }> }) => Promise<Response> };
  for (const query of ["?limit=25", "?cursor=", "?limit=1&limit=2", "?unknown=1",
    "?levels=一等奖&excludeLevels=二等奖", "?excludeLevels=", `?excludeLevels=${"甲".repeat(121)}`]) {
    const response = await route.GET(new Request("http://local/api/awards/years/2030/" + competitionId + query), { params: Promise.resolve({ year: "2030", competitionId }) });
    assert.equal(response.status, 400);
  }
  assert.equal(guards, 7); assert.equal(reads, 0); assert.equal(assets, 0);
});
