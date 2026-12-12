import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { parseParticipationQuery, validateCompetitionSelection } from "@/lib/admin/participation-query";
import { participationAccess, participationCapabilities } from "@/server/services/participation-service";
import type { SessionUser } from "@/lib/auth/session";

test("participation requests reject unknown filters, unbounded pages and ambiguous status scopes", () => {
  const parse = (s: string) => parseParticipationQuery(new URLSearchParams(s), "list");
  for (const q of ["page=0", "page=2&page=3", "pageSize=101", "name=private", "scope=global", "sort=heat",
    "countingBasis=ever-submitted&registrationStatus=withdrawn", "windowVersion=1",
    "from=2000-01-01T00:00Z&to=2026-01-02T00:00Z", "from=2026-02-30T00:00Z"]) assert.throws(() => parse(q), q);
  assert.equal(parse("").pageSize, 20);
  assert.equal(parse("pageSize=100").pageSize, 100);
  assert.equal(parse("registrationStatus=withdrawn").countingBasis, "record");
});

test("aggregate scope cannot combine a security role and a competition grant or open a roster", () => {
  const id = randomUUID(), outside = randomUUID();
  const viewer: SessionUser = { id: randomUUID(), name: "synthetic", source: "authjs", role: "competition_admin",
    roles: ["competition_admin", "security_admin"], scopedCompetitionIds: [id], scopedClubSlugs: [] };
  assert.deepEqual(participationAccess(viewer, null, "list"), [id]);
  assert.throws(() => participationAccess(viewer, [outside], "overview"));
  assert.throws(() => participationAccess(viewer, [outside], "trend"));
  assert.deepEqual(participationAccess(viewer, [id], "trend"), [id]);
  assert.throws(() => participationAccess(viewer, [id, outside], "compare"));
  assert.throws(() => participationAccess({ ...viewer, roles: ["student_user"] }, [id], "overview"));
  const analyst: SessionUser = { ...viewer, roles: ["analytics_viewer"] };
  assert.equal(participationCapabilities(analyst, id).canReadParticipants, false);
  assert.throws(() => participationAccess(analyst, [id], "participants"));
  assert.throws(() => validateCompetitionSelection([id, id], "relations", null));
  assert.throws(() => validateCompetitionSelection(Array.from({length: 11}, () => randomUUID()), "compare", null));
});

test("trend fixes the counting basis and accepts only named groups and valid window selectors", () => {
  const parse = (input: string) => parseParticipationQuery(new URLSearchParams(input), "trend");
  assert.equal(parse("groupBy=major").countingBasis, "ever-submitted");
  for (const q of ["countingBasis=approved", "registrationStatus=withdrawn", "groupBy=name", "windowVersion=1"]) {
    assert.throws(() => parse(q));
  }
});

test("relation selection requires aggregate scope for every id and both independent roster grants", () => {
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  const viewer: SessionUser = { id: randomUUID(), name: "synthetic", source: "authjs", role: "analytics_viewer",
    roles: ["analytics_viewer"], scopedCompetitionIds: [], scopedClubSlugs: [] };
  const ids = [first, second, third];
  assert.deepEqual(participationAccess(viewer, ids, "relations"), ids);
  assert.throws(() => participationAccess(viewer, [first, second], "intersection"));
  assert.throws(() => validateCompetitionSelection(ids, "relations", [first, second]));
  assert.throws(() => validateCompetitionSelection([first, first.toUpperCase()], "relations", null));
  assert.throws(() => validateCompetitionSelection(Array.from({length: 21}, () => randomUUID()), "relations", null));
  assert.throws(() => validateCompetitionSelection(ids, "intersection", null));
});
