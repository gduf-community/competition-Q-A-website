import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { analyticsFixture, apiRequest, assertSecurity, csrf, origin, piiOperator, pool } from "../participation-http";

test("participation HTTP relation matrix hides identities and rechecks both grants against the entire selection", async () => {
  const { one, two, empty, owner, student } = await analyticsFixture();
  const ids = [two, empty, one];
  const path = "/api/admin/analytics/relations";
  const get = async (cookie: string, selection = ids, status = 200) => {
    const response = await apiRequest(path + "?ids=" + selection.join(","), { headers: { cookie } });
    assert.equal(response.status, status);
    assertSecurity(response, true);
    const json = await response.json();
    assert.doesNotMatch(JSON.stringify(json), new RegExp([owner, student.name, "participant_key", "@example.invalid"].join("|")));
    return json;
  };
  const post = async (cookie: string, snapshotToken: string, status: number, extra = {}) => {
    const response = await apiRequest(path + "/participants", {
      method: "POST", headers: { cookie, origin, "content-type": "application/json", "x-csrf-token": csrf },
      body: JSON.stringify({ ids, leftId: two, rightId: one, snapshotToken, page: 1, pageSize: 20, ...extra }),
    });
    assert.equal(response.status, status);
    assertSecurity(response, true);
    const json = await response.json();
    assert.ok(!JSON.stringify(json).includes(owner));
    if (!response.ok) assert.ok(!JSON.stringify(json).includes(student.name));
    return json;
  };
  const viewer = await piiOperator([{ role: "analytics_viewer" }]);
  const matrix = await get(viewer.cookie);
  assert.deepEqual(matrix.nodes.map((node: { competitionId: string }) => node.competitionId), ids);
  assert.equal(matrix.pairs.length, 6);
  assert.ok(matrix.pairs.every((p: { canReadParticipants: boolean }) => !p.canReadParticipants));
  await post(viewer.cookie, matrix.snapshotToken, 403);
  await get(viewer.cookie, [one, one], 400);
  await get(viewer.cookie, Array.from({ length: 21 }, () => randomUUID()), 400);
  const limited = await piiOperator([{ role: "competition_admin", competitionId: one }, { role: "competition_admin", competitionId: two }]);
  await get(limited.cookie, ids, 403);
  await post(limited.cookie, matrix.snapshotToken, 403);
  const actor = await piiOperator([{ role: "analytics_viewer" }, { role: "competition_admin", competitionId: one },
    { role: "competition_admin", competitionId: two }]);
  const { pairs, snapshotToken } = await get(actor.cookie);
  const pair = pairs.find((p: { leftId: string; rightId: string }) => p.leftId === two && p.rightId === one);
  assert.deepEqual(pair, { leftId: two, rightId: one, intersection: 1, union: 1, jaccard: 1, canReadParticipants: true });
  const roster = await post(actor.cookie, snapshotToken, 200);
  assert.equal(roster.total, 1);
  assert.deepEqual(roster.participants, [{ name: student.name, grade: student.grade, major: student.major, college: student.college }]);
  const { rows } = await pool.query("SELECT metadata_json FROM event_log WHERE user_id=$1 AND event_type='admin.participation.intersection'", [actor.id]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].metadata_json.competitionIds, [two, one]);
  assert.ok(!JSON.stringify(rows).includes(student.name));
  await post(actor.cookie, snapshotToken, 400, { leftId: one });
  await post(actor.cookie, snapshotToken, 400, { rightId: randomUUID() });
  await post(actor.cookie, snapshotToken, 400, { pageSize: 101 });
  await post(actor.cookie, snapshotToken, 403, { rightId: empty });
  await pool.query(`CREATE FUNCTION fail_intersection_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type='admin.participation.intersection' THEN RETURN NULL; END IF; RETURN NEW; END $$;
    CREATE TRIGGER fail_intersection BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION fail_intersection_receipt()`);
  try { await post(actor.cookie, snapshotToken, 503); }
  finally { await pool.query("DROP TRIGGER fail_intersection ON event_log; DROP FUNCTION fail_intersection_receipt()"); }
  await pool.query("UPDATE competition SET title=title||'更新' WHERE id=$1", [empty]);
  await post(actor.cookie, snapshotToken, 409);
  await pool.query("UPDATE role_assignment SET revoked_at=now() WHERE id=$1", [actor.grantIds[2]]);
  const revoked = await get(actor.cookie);
  assert.ok(!revoked.pairs.some((p: { canReadParticipants: boolean }) => p.canReadParticipants));
  await post(actor.cookie, revoked.snapshotToken, 403);
});
