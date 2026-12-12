import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import * as XLSX from "xlsx";
import { getDb } from "@/lib/db/client";
import type { SessionUser } from "@/lib/auth/session";
import { parseParticipationQuery, ParticipationError } from "@/lib/admin/participation-query";
import { RegistrationDataError } from "@/server/permissions/registration-data-permissions";
import { getParticipationCompetitions, participationSnapshot } from "@/server/repositories/participation-repository";
import { getParticipationIntersection, getParticipationRelations } from "@/server/repositories/participation-relations";
import { getParticipantRelations, getParticipants, type ParticipantFilter } from "@/server/repositories/participation-people-repository";
import { auditParticipationDisclosure, participationAccess } from "@/server/services/participation-service";
import { participantHistoryScope, participantWorkbook, readParticipantFilters } from "@/server/services/participation-people-service";

const target = new URL(process.env.TEST_DATABASE_URL ?? "about:blank");
if (!["postgres:", "postgresql:"].includes(target.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
  || !/^\/[a-z0-9_]+_test$/.test(target.pathname) || target.search) throw Error("Explicit loopback *_test database required.");
const setup = new Pool({ connectionString: target.toString() });
const database = "people_" + randomUUID().replaceAll("-", "") + "_test";
target.pathname = "/" + database;
const pool = new Pool({ connectionString: target.toString() });
const one = randomUUID(), two = randomUUID(), large = randomUUID();
const a = randomUUID(), b = randomUUID(), studentKey = randomUUID(), admin = randomUUID();
const actor: SessionUser = {
  id: admin, source: "authjs", name: "Synthetic", role: "competition_admin", roles: ["competition_admin"],
  scopedClubSlugs: [], scopedCompetitionIds: [one],
  registrationGrants: [{ id: randomUUID(), role: "competition_admin", scopeType: "competition", competitionId: one,
    clubSlug: null, expiresAt: null, revokedAt: null }],
};
let created = false;
before(async () => {
  await setup.query('CREATE DATABASE "' + database + '"');
  created = true;
  process.env.DATABASE_URL = target.toString();
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter(item => item.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, directory), "utf8"));
  }
  for (const id of [a, b, admin]) {
    await pool.query(`INSERT INTO "user"(id,name,email,email_verified,analytics_student_kind,grade,major)
      VALUES($1,'synthetic',$2,now(),'student','2024','new')`, [id, id + "@example.invalid"]);
    await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'student_user','global')", [id]);
  }
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'super_admin','global')", [admin]);
  for (const id of [one, two, large]) {
    await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,registration_mode,status)
      VALUES($1::uuid,$1::text,'synthetic','math','summary','dept','team','finished')`, [id]);
    const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES($1) RETURNING id", [id])).rows[0].id;
    const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES($1,1) RETURNING id", [form])).rows[0].id;
    for (const [i, user] of (id === one ? [a, a, b] : [a]).entries()) {
      const snap = { userId: user, accountKind: "student", name: "=same", major: "old", grade: "2024级", college: "math" };
      const payload = { selectedSubTrack: String(i), teamName: "+team" + i };
      const at = "2025-01-0" + (i + 1) + "T00:00Z";
      const registration = (await pool.query(`INSERT INTO registration(registration_no,competition_id,applicant_user_id,
        apply_mode,status,revision_no,form_version_id,payload_json,submitted_at,applicant_snapshot_json)
        VALUES($1,$2,$3,'team',$4,1,$5,$6,$7,$8) RETURNING id`, [randomUUID().replaceAll("-", ""), id, user,
        i === 0 ? "approved" : "submitted", version, payload, at, snap])).rows[0].id;
      const team = id === one && i === 0 ? [
        { memberRole: "advisor" }, { memberRole: "member", name: "=same" },
        { memberRole: "member", name: "independent" }, { memberRole: "member", name: "=same" },
      ] : [];
      await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,
        applicant_snapshot_json,team_snapshot_json,form_version_id,created_by,created_at,payload_snapshot_json)
        VALUES($1,1,'submit',$2,$3,$4,$5,$6,$7)`, [registration, snap, JSON.stringify(team), version, user, at, payload]);
      if (team.length) {
        for (const [slot, account, school] of [["team:1", b, null], ["team:2", null, studentKey]]) {
          await pool.query(`SELECT correct_analytics_participant($1,id,$2,1,$3,$4,'synthetic','fixture')
            FROM registration_participant WHERE registration_id=$5 AND source_slot=$6`, [randomUUID(), admin, account, school, registration, slot]);
        }
      }
    }
  }
});
after(async () => {
  await pool.end();
  await (globalThis as { __competitionPool?: Pool }).__competitionPool?.end();
  if (created) await setup.query('DROP DATABASE "' + database + '"');
  await setup.end();
});

const read = (params = "", filter: ParticipantFilter = {}, exporting = false, id = one) => getDb().transaction(async tx => {
  const query = parseParticipationQuery(new URLSearchParams(params), "participants");
  const { metadata } = await participationSnapshot(tx, [id], query, admin);
  const list = await getParticipants(tx, id, query, metadata.asOf, filter, exporting);
  const [overview] = await getParticipationCompetitions(tx, [id], query, metadata.asOf);
  return { ...list, metadata, overview };
}, { isolationLevel: "repeatable read", accessMode: "read only" });

test("participant pages reconcile with the chart, separate unresolved slots and never merge names", async () => {
  const all = await read();
  assert.equal(all.total, all.overview.counts.participantCount);
  assert.equal(all.total, 3);
  assert.equal(all.unresolvedMemberRecordCount, 1);
  assert.equal(all.unresolvedMemberRecordCount, all.overview.counts.unresolvedMemberRecordCount);
  assert.doesNotMatch(JSON.stringify(all), new RegExp([a, b, studentKey, "@example.invalid", "participant_key"].join("|")));
  const leader = all.participants.find(row => row.roles.length === 1 && row.platformLinked)!;
  assert.deepEqual(leader.statuses, ["approved", "submitted"]);
  assert.deepEqual(leader.teamNames, ["+team0", "+team1"]);
  assert.equal(leader.relationCount, 2);
  assert.equal(leader.firstSubmittedAt, "2025-01-01T00:00:00.000Z");
  assert.deepEqual(all.participants.find(row => row.roles.length === 2)?.roles, ["leader", "member"]);
  assert.equal((await read("", { name: "=same" })).total, 2);
  assert.equal((await read("", { name: "same" })).total, 0);
  for (const params of ["grade=2024&major=old&college=math", "populationGroup=true&major=new",
    "registrationStatus=submitted", "countingBasis=ever-submitted", "firstTo=2025-01-01T00:00:00Z"]) {
    const page = await read(params);
    assert.equal(page.total, page.overview.counts.participantCount);
  }
  const params = "pageSize=1&snapshotToken=" + all.metadata.snapshotToken;
  const first = await read(params);
  const second = await read(params, { cursor: first.nextCursor! });
  const third = await read(params, { cursor: second.nextCursor! });
  assert.equal(third.nextCursor, null);
  assert.deepEqual([...first.participants, ...second.participants, ...third.participants], all.participants);
  await assert.rejects(read(params, { cursor: randomUUID() }), { code: "INVALID_CURSOR" });
  await assert.rejects(read("episodeId=" + randomUUID()), { status: 404, code: "WINDOW_NOT_FOUND" });
  await pool.query("UPDATE competition SET title='synthetic-2' WHERE id=$1", [one]);
  await assert.rejects(read(params, { cursor: first.nextCursor! }), { status: 409 });
});

test("participant detail history respects current raw permissions and excludes same-name students", async () => {
  const list = await read();
  const leader = list.participants.find(row => row.roles.length === 1 && row.platformLinked)!;
  const other = list.participants.find(row => !row.platformLinked)!;
  const relations = (id: string, ids: string[] | null) => getDb().transaction(tx => getParticipantRelations(tx, one,
    parseParticipationQuery(new URLSearchParams(), "participants"), list.metadata.asOf, id, ids));
  assert.deepEqual(participantHistoryScope(actor), [one]);
  assert.equal((await relations(leader.participantId, participantHistoryScope(actor))).length, 2);
  assert.equal((await relations(leader.participantId, [one, two])).length, 3);
  assert.equal((await relations(leader.participantId, null)).length, 4);
  assert.equal((await relations(other.participantId, null)).length, 1);
  assert.equal((await read("", { participantId: leader.participantId }, false, two)).total, 0);
  const grant = actor.registrationGrants![0];
  for (const view of ["participants", "export"] as const) {
    participationAccess(actor, [one], view);
    assert.throws(() => participationAccess(actor, [two], view), ParticipationError);
    for (const update of [{ revokedAt: new Date() }, { expiresAt: new Date(0) }, { role: "analytics_viewer" }, { role: "temporary_admin" }]) {
      const without = { ...actor, registrationGrants: [{ ...grant, ...update }] };
      assert.throws(() => participationAccess(without, [one], view), RegistrationDataError);
      assert.deepEqual(participantHistoryScope(without), []);
    }
  }
});

test("participant filters reject names in URLs, invalid cursors, oversized bodies and unpinned exports", async () => {
  const parse = (action: "list" | "query" | "detail" | "export", body: object, params = "") => {
    const filters: ParticipantFilter = {};
    const request = new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) });
    const url = new URLSearchParams(params);
    return readParticipantFilters(request, url, action, filters).then(values => values instanceof Response ? values.status :
      { filters, query: parseParticipationQuery(url, "participants", values) });
  };
  await assert.rejects(parse("list", {}, "name=synthetic"), { status: 400 });
  await assert.rejects(parse("query", { cursor: randomUUID() }), { status: 400 });
  await assert.rejects(parse("export", { name: "synthetic" }), { status: 400 });
  await assert.rejects(parse("detail", { participantId: "business", snapshotToken: "a".repeat(64) }), { status: 400 });
  assert.equal(await parse("query", { name: "a".repeat(1048576) }), 413);
  const ok = await parse("query", { name: "=same", grade: "2024" });
  assert.ok(typeof ok !== "number" && ok.filters.name === "=same" && ok.query.grade === "2024");
});

test("participant workbook neutralizes cells, writes a minimal receipt and aborts on missing audit", async () => {
  const list = await read("", { name: "=same" }, true);
  const response = participantWorkbook(list.participants);
  assert.match(response.headers.get("Cache-Control")!, /private.*no-store/);
  const book = XLSX.read(await response.arrayBuffer());
  const sheet = book.Sheets[book.SheetNames[0]];
  assert.equal(sheet.A2.v, "'=same");
  assert.equal(sheet.A2.f, undefined);
  assert.match(sheet.H2.v, /^'\+team/);
  assert.equal(XLSX.utils.sheet_to_json(sheet).length, 2);
  const receipt = () => getDb().transaction(tx => auditParticipationDisclosure(tx, actor, [one], "export", list.total));
  await receipt();
  const audit = await pool.query("SELECT metadata_json FROM event_log WHERE event_type='admin.participation.export'");
  assert.equal(audit.rows[0].metadata_json.rowCount, 2);
  assert.doesNotMatch(JSON.stringify(audit.rows), /=same|team|participant_key/);
  await pool.query(`CREATE FUNCTION skip_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
    CREATE TRIGGER skip_receipt BEFORE INSERT ON event_log FOR EACH ROW EXECUTE FUNCTION skip_receipt()`);
  await assert.rejects(receipt(), { status: 503 });
});

test("participant exports reject 501 students and 10001 member slots even when a name narrows results", async () => {
  const add = (start: number, end: number, trusted: boolean) => pool.query(`
    INSERT INTO registration_participant(registration_id,revision_id,revision_no,source_slot,member_role,
      participant_key,verified_student_key,identity_trust,identity_source,academic_snapshot_json,observed_at,submitted_at)
    SELECT r.id,v.id,1,'team:'||i,'member',CASE WHEN $4 THEN 'student:'||k::text END,CASE WHEN $4 THEN k END,
      CASE WHEN $4 THEN 'verified' ELSE 'unresolved' END,'synthetic','{}',v.created_at,v.created_at
    FROM registration r JOIN registration_revision v ON v.registration_id=r.id
    CROSS JOIN (SELECT i,gen_random_uuid() k FROM generate_series($1::int,$2::int) i) slots
    WHERE r.competition_id=$3`, [start,end,large,trusted]);
  await add(1,499,true);
  assert.equal((await read("", {}, true, large)).participants.length, 500);
  await add(500,500,true);
  await assert.rejects(read("", {}, true, large), { status: 413, code: "RESULT_LIMIT" });
  await add(501,9999,false);
  assert.equal((await read("", { name: "=same" }, true, large)).total, 1);
  await add(10000,10000,false);
  await assert.rejects(read("", { name: "=same" }, true, large), { status: 413, code: "SCAN_LIMIT" });
});

test("participation relations use verified accounts, preserve order, and keep empty unions undefined", async () => {
  const ids = Array.from({ length: 20 }, () => randomUUID());
  const [first, second, equal, separate, empty, alsoEmpty] = ids;
  const c = randomUUID();
  await pool.query(`INSERT INTO "user"(id,name,email,email_verified,analytics_student_kind)
    VALUES($1,'synthetic',$2,now(),'student')`, [c, c + "@example.invalid"]);
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,registration_mode,status)
    SELECT id,id::text,'synthetic','math','summary','dept','team','finished' FROM unnest($1::uuid[]) id`, [ids]);
  for (const [id, users] of [[first, [a, a, b]], [second, [b, c]], [equal, [a, b]], [separate, [c]]] as const) {
    const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES($1) RETURNING id", [id])).rows[0].id;
    const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES($1,1) RETURNING id", [form])).rows[0].id;
    for (const [i, user] of users.entries()) {
      const snap = { userId: user, accountKind: "student", name: "shared-name", grade: "2024", major: "math", college: "science" };
      const registration = (await pool.query(`INSERT INTO registration(registration_no,competition_id,
        applicant_user_id,apply_mode,status,revision_no,form_version_id,payload_json,submitted_at,applicant_snapshot_json)
        VALUES($1,$2,$3,'team',$4,1,$5,$6,'2025-01-02T00:00Z',$7) RETURNING id`, [randomUUID().replaceAll("-", ""),
        id, user, user === b ? "approved" : "submitted", version, { selectedSubTrack: String(i) }, snap])).rows[0].id;
      await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,
        applicant_snapshot_json,team_snapshot_json,form_version_id,created_by,created_at)
        VALUES($1,1,'submit',$2,$3,$4,$5,'2025-01-02T00:00Z')`, [registration, snap,
        JSON.stringify([{ name: "shared-name" }, { name: "shared-name" }]), version, user]);
      await pool.query(`SELECT correct_analytics_participant($1,id,$2,1,null,$3,'synthetic','fixture')
        FROM registration_participant WHERE registration_id=$4 AND source_slot='team:0'`, [randomUUID(), admin, studentKey, registration]);
    }
  }
  const matrix = (selected: string[], params = "") => getDb().transaction(async tx => {
    const query = parseParticipationQuery(new URLSearchParams(params), "relations");
    const { metadata } = await participationSnapshot(tx, selected, query, admin);
    return getParticipationRelations(tx, selected, query, metadata.asOf);
  });
  const full = await matrix(ids);
  assert.deepEqual(full.nodes.map(node => node.competitionId), ids);
  assert.deepEqual(full.nodes.slice(0, 5).map(node => node.count), [2, 2, 2, 1, 0]);
  assert.equal(full.pairs.length, 210);
  assert.equal(full.pairs.filter(pair => pair.leftId !== pair.rightId).length, 190);
  assert.doesNotMatch(JSON.stringify(full), new RegExp([a, b, c, studentKey, "shared-name", "user_id"].join("|")));
  const pair = (x: string, y: string) => full.pairs.find(row => row.leftId === x && row.rightId === y)!;
  assert.equal(pair(first, first).jaccard, 1);
  assert.equal(pair(first, second).intersection, 1);
  assert.equal(pair(first, second).union, 3);
  assert.equal(pair(first, second).jaccard, 1 / 3);
  assert.equal(pair(first, equal).jaccard, 1);
  assert.equal(pair(first, separate).jaccard, 0);
  assert.equal(pair(first, empty).jaccard, 0);
  assert.equal(pair(empty, empty).jaccard, null);
  assert.equal(pair(empty, alsoEmpty).jaccard, null);
  assert.equal((await matrix([second, first])).pairs[1].jaccard, 1 / 3);
  assert.equal((await matrix([first, second], "countingBasis=approved")).pairs[1].jaccard, 1);
  assert.equal((await matrix([first, second], "to=2025-01-02T00:00:00Z")).pairs[1].jaccard, null);
  const roster = (x: string, y: string, page = 1) => getDb().transaction(tx => getParticipationIntersection(tx, [x, y],
    parseParticipationQuery(new URLSearchParams("pageSize=1&page=" + page), "intersection"), new Date().toISOString()));
  assert.equal((await roster(first, second)).total, 1);
  assert.equal((await roster(first, separate)).total, 0);
  const last = await roster(first, equal, 2);
  assert.equal(last.total, 2);
  assert.deepEqual(last.participants, [{ name: "shared-name", grade: "2024", major: "math", college: "science" }]);
  assert.deepEqual((await roster(first, equal, 3)).participants, []);
});
