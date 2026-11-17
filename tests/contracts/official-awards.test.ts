import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import path from "node:path";
import { before, test } from "node:test";
import { pathToFileURL } from "node:url";

import { awardExportQuery, awardLevelCode, awardListQuery, awardPatchInput, awardUuid, officialAwardListDto } from "../../src/lib/contracts/official-awards";

// Schema-level synthetic examples, not database/HTTP producer evidence. Load the
// actual companion consumer so neither side can satisfy a hand-copied contract.
async function loadCompanion() {
  const directory = process.env.TEST_WEB_DIRECTORY;
  assert.ok(directory && path.isAbsolute(directory), "test:contracts requires an absolute TEST_WEB_DIRECTORY pointing to the intended Web checkout");
  const load = async (relative: string) => {
    const file = path.join(directory, "src/lib", relative);
    assert.ok((await stat(file)).isFile(), `Companion Web module is missing: ${file}`);
    return import(pathToFileURL(file).href);
  };
  const [contracts, members, query, transport] = await Promise.all([
    load("contracts/official-awards.ts"), load("official-awards/members.ts"),
    load("official-awards/query.ts"), load("web-transport.ts"),
  ]);
  for (const [module, names] of [[contracts, ["parseOfficialAwardList", "buildAwardQuery"]], [members, ["buildAwardCorrection", "toDrafts"]], [query, ["buildListQuery", "filtersToSearch"]], [transport, ["hasBrowserApiCapability"]]] as const) {
    for (const name of names) assert.equal(typeof module[name], "function", `Companion Web must export ${name}`);
  }
  return { contracts, members, query, transport };
}

let web: Awaited<ReturnType<typeof loadCompanion>>;
before(async () => { web = await loadCompanion(); });

const id = (index: number) => `10000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
const competitionId = id(1);
function roster() {
  const sources = ["official", "registration", "manual", "unknown"] as const;
  return officialAwardListDto.parse({
    competitionId, rowCount: awardLevelCode.options.length,
    permissions: { canExport: true, canCorrect: true, canVoid: true },
    summary: { awardCount: 8, memberCount: 32, verifiedPersonCount: 1, unverifiedMemberCount: 24 },
    hasMore: true, nextCursor: "opaque-cursor_with+padding=",
    items: awardLevelCode.options.map((levelCode, index) => ({
      awardId: id(10 + index), competitionId, originBatchId: id(2), version: 1,
      confirmedAt: "2026-10-20T01:00:00.123Z", updatedAt: "2026-10-20T01:00:00.123Z",
      awardKind: "team", awardTitleRaw: "合成奖项", levelRaw: index ? "官方原等级" : null, levelCode,
      awardYear: index ? 2026 : null, awardDate: null, teamName: null, subTrack: null, externalAwardNo: null, status: "confirmed",
      members: sources.map((snapshotSource, position) => ({
        memberId: id(100 + index * 10 + position), personId: position === 0 ? id(3) : null,
        officialName: "合成学生原名", displayName: `合成学生${position}`,
        school: null, college: position ? "获奖时学院" : null, major: null, grade: null, studentNoMasked: position ? "00***01" : null,
        identityState: position === 0 ? "verified" : "unverified", snapshotSource,
        snapshotSources: { school: "unknown", college: snapshotSource, major: "unknown", grade: "unknown" },
        sourceRegistrationId: snapshotSource === "registration" ? id(4) : null,
        sourceRevisionNo: snapshotSource === "registration" ? 2 : null,
        sourceMemberKind: snapshotSource === "registration" ? "team_member" : null,
        sourceMemberPosition: snapshotSource === "registration" ? 1 : null,
      })),
      advisors: [0, 1].map(position => ({
        advisorId: id(300 + index * 10 + position), officialName: null, displayName: "同名合成老师",
        college: null, major: "保留的老师专业", snapshotSource: "manual", sourceRegistrationId: null, sourceRevisionNo: null,
      })),
    })),
  });
}

test("API Schema serializes every level, nullable snapshot and source into the real Web consumer", () => {
  const payload = roster();
  const parsed = web.contracts.parseOfficialAwardList(JSON.parse(JSON.stringify(payload)));
  assert.deepEqual(parsed.summary, payload.summary);
  assert.deepEqual(parsed.permissions, payload.permissions);
  assert.equal(parsed.hasMore, true); assert.equal(parsed.nextCursor, payload.nextCursor);
  for (const [index, row] of payload.items.entries()) {
    const actual = parsed.items[index];
    assert.equal(actual.levelCode, row.levelCode); assert.equal(actual.awardYear, row.awardYear);
    assert.equal(actual.memberCount, row.members.length); assert.equal(actual.teamName, null);
    for (const [position, member] of row.members.entries()) {
      assert.equal(actual.members[position].name, member.displayName);
      assert.equal(actual.members[position].verification, member.identityState);
      assert.equal(actual.members[position].source, member.snapshotSource);
      assert.equal(actual.members[position].personId, member.personId);
      assert.equal(actual.members[position].grade, null);
    }
  }
  const empty = officialAwardListDto.parse({ ...payload, items: [], rowCount: 0, summary: { awardCount: 0, memberCount: 0, verifiedPersonCount: 0, unverifiedMemberCount: 0 }, hasMore: false, nextCursor: null, permissions: { canExport: false, canCorrect: false, canVoid: false } });
  const end = web.contracts.parseOfficialAwardList(JSON.parse(JSON.stringify(empty)));
  assert.deepEqual(end.items, []); assert.equal(end.hasMore, false); assert.equal(end.nextCursor, null);
  assert.deepEqual(end.permissions, empty.permissions);
});

test("real Web correction commands satisfy API Schema and preserve concurrent changes and stable advisor IDs", () => {
  const base = web.contracts.parseOfficialAwardList(JSON.parse(JSON.stringify(roster()))).items[0];
  const latest = structuredClone(base);
  latest.version = 2; latest.teamName = "并发团队名"; latest.members[0].college = "并发学院";
  latest.members.push({ ...latest.members[0], memberId: id(900), name: "并发新增成员" });
  latest.advisors.push({ ...latest.advisors[0], advisorId: id(901), name: "并发新增老师" });
  const drafts = web.members.toDrafts(base.members);
  drafts[0].grade = "2025级";
  drafts.splice(1, 1);
  drafts.push({ memberId: null, name: "人工新增", grade: "", college: "", major: "" });
  const patch = awardPatchInput.parse(JSON.parse(JSON.stringify(web.members.buildAwardCorrection(base, latest, {
    levelCode: base.levelCode, teamName: base.teamName ?? "", subTrack: base.subTrack ?? "", reason: "核对合成快照",
    members: drafts, advisors: [{ advisorId: base.advisors[1].advisorId, name: base.advisors[1].name, college: "" }],
  }))));
  assert.equal(patch.expectedVersion, 2); assert.deepEqual(patch.fields, {});
  assert.deepEqual(patch.members, [
    { operation: "update", memberId: base.members[0].memberId, fields: { grade: "2025级" } },
    { operation: "create", fields: { officialName: "人工新增", grade: null, college: null, major: null } },
    { operation: "remove", memberId: base.members[1].memberId },
  ]);
  assert.deepEqual(patch.advisors?.map(advisor => advisor.advisorId), [base.advisors[1].advisorId, id(901)]);
  assert.ok(patch.advisors?.every(advisor => !Object.hasOwn(advisor, "college") && !Object.hasOwn(advisor, "major")));
});

test("real Web list and export filter builders satisfy the API query Schemas", () => {
  for (const level of awardLevelCode.options) {
    const filters = { year: "2026", level, subTrack: "中文赛道", q: "  中文'%_\\  " };
    const filterQuery = web.query.filtersToSearch(filters);
    assert.equal(filterQuery, web.contracts.buildAwardQuery(filters));
    const expected = { year: 2026, level, subTrack: "中文赛道", q: "中文'%_\\", sort: "confirmedAt" };
    const listQuery = web.query.buildListQuery(filters, "opaque+cursor=", 20);
    assert.deepEqual(awardListQuery.parse(Object.fromEntries(new URLSearchParams(listQuery))), { ...expected, cursor: "opaque+cursor=", limit: 20 });
    assert.equal(listQuery, web.contracts.buildAwardQuery(filters, { cursor: "opaque+cursor=", limit: 20 }));
    for (const format of ["csv", "xlsx"]) for (const view of ["award", "member"]) {
      const params = new URLSearchParams(filterQuery); params.set("format", format); params.set("view", view);
      assert.deepEqual(awardExportQuery.parse(Object.fromEntries(params)), { ...expected, format, view });
    }
  }
  const defaults = { year: "all", level: "all", subTrack: "all", q: "  " };
  assert.equal(web.query.filtersToSearch(defaults), "");
  assert.deepEqual(awardListQuery.parse(Object.fromEntries(new URLSearchParams(web.query.buildListQuery(defaults, null, 100)))), { limit: 100, sort: "confirmedAt" });
});

test("official BFF methods accept the API UUID domain without opening public, extra paths or wrong methods", () => {
  const config = { api: new URL("http://127.0.0.1:3001"), web: new URL("https://web.example.invalid"), business: true, clientIpHeader: undefined, serviceToken: "a".repeat(64) };
  const accepted = [...Array.from({ length: 8 }, (_, index) => `abcdef01-abcd-${index + 1}abc-8abc-abcdef012345`), "ABCDEF01-ABCD-4ABC-8ABC-ABCDEF012345", "00000000-0000-0000-0000-000000000000", "ffffffff-ffff-ffff-ffff-ffffffffffff"];
  const rejected = ["not-a-uuid", "abcdef01-abcd-9abc-8abc-abcdef012345", "abcdef01-abcd-4abc-7abc-abcdef012345", "abcdef01-abcd-4abc-8abc-abcdef01234", "abcdef01-abcd-4abc-8abc-abcdef01234g"];
  const paths = (value: string): Array<[string, string]> => [["GET", `/api/admin/official-awards/competitions/${value}`], ["GET", `/api/admin/official-awards/competitions/${value}/export`], ["PATCH", `/api/admin/official-awards/${value}`], ["POST", `/api/admin/official-awards/${value}/void`]];
  const permits = (method: string, pathname: string, business = true) => web.transport.hasBrowserApiCapability(new Request(config.web.origin + pathname, { method }), { ...config, business });
  for (const value of accepted) {
    assert.equal(awardUuid.safeParse(value).success, true, value);
    for (const [method, pathname] of paths(value)) {
      assert.equal(permits(method, pathname), true, `API UUID accepted by BFF: ${method} ${pathname}`);
      assert.equal(permits(method, pathname, false), false, `public must deny ${pathname}`);
      for (const wrong of ["GET", "HEAD", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"]) if (wrong !== method) assert.equal(permits(wrong, pathname), false, `${wrong} ${pathname}`);
      assert.equal(permits(method, pathname + "/extra"), false, pathname);
    }
  }
  for (const value of rejected) {
    assert.equal(awardUuid.safeParse(value).success, false, value);
    for (const [method, pathname] of paths(value)) assert.equal(permits(method, pathname), false, pathname);
  }
});
