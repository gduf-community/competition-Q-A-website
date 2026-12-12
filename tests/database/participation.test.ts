import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { parseParticipationQuery, ParticipationError } from "@/lib/admin/participation-query";
import { getParticipationCompetitions, participationSnapshot } from "@/server/repositories/participation-repository";

import { getParticipationDistributions } from "@/server/repositories/participation-distribution";

const target = new URL(process.env.TEST_DATABASE_URL ?? "about:blank");
if (!["postgres:", "postgresql:"].includes(target.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
  || !/^\/[a-z0-9_]+_test$/.test(target.pathname) || target.search) throw Error("Explicit loopback *_test database required.");
const setup = new Pool({ connectionString: target.toString() });
const name = "participation_" + randomUUID().replaceAll("-", "") + "_test";
target.pathname = "/" + name;
const pool = new Pool({ connectionString: target.toString() });
const one = randomUUID(), two = randomUUID(), empty = randomUUID();
const a = randomUUID(), b = randomUUID(), staff = randomUUID(), mixed = randomUUID();
let created = false;
before(async () => {
  await setup.query('CREATE DATABASE "' + name + '"');
  created = true;
  process.env.DATABASE_URL = target.toString();
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter(item => item.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, directory), "utf8"));
  }
  for (const [id, kind, major] of [[a, "student", "new"], [b, "student", "new"], [staff, "teacher", "staff"], [mixed, "student", null]]) {
    await pool.query(`INSERT INTO "user"(id,name,email,email_verified,analytics_student_kind,grade,major)
      VALUES($1,'synthetic-name',$2,now(),$3,'2024',$4)`, [id, id + "@example.invalid", kind, major]);
    await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'student_user','global')", [id]);
  }
  await pool.query("INSERT INTO role_assignment(user_id,role,scope_type) VALUES($1,'business_admin','global')", [mixed]);
  for (const id of [one, two, empty]) {
    await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,registration_mode,status,registration_start_at,registration_end_at)
      VALUES($1::uuid,$1::text,'synthetic','math','summary','dept','team','finished','2025-01-01T00:00Z','2025-01-05T00:00Z')`, [id]);
    const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES($1) RETURNING id", [id])).rows[0].id;
    const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES($1,1) RETURNING id", [form])).rows[0].id;
    if (id === empty) continue;
    for (const [i, user] of (id === one ? [a, a, b, staff, b, a, b, mixed] : [a]).entries()) {
      const status = ["approved", "submitted", "submitted", "submitted", "withdrawn", "rejected", "cancelled", "draft"][i];
      const snap = { userId: user, accountKind: user === staff ? "teacher" : "student", major: user === b ? null : "old", grade: "2024级" };
      const registration = (await pool.query(`INSERT INTO registration(registration_no,competition_id,applicant_user_id,
        apply_mode,status,revision_no,form_version_id,payload_json,submitted_at,applicant_snapshot_json)
        VALUES($1,$2,$3,'team',$4,1,$5,$6,'2025-01-02T00:00Z',$7) RETURNING id`,
        [randomUUID().replaceAll("-", ""), id, user, status, version, { selectedSubTrack: String(i) }, snap])).rows[0].id;
      if (status !== "draft") await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,
        applicant_snapshot_json,team_snapshot_json,form_version_id,created_by,created_at)
        VALUES($1,1,'submit',$2,$3,$4,$5,'2025-01-02T00:00Z')`, [registration, snap,
        JSON.stringify(i === 0 && id === one ? [{ memberRole: "advisor" }, { memberRole: "member" }] : []), version, user]);
    }
  }
});
after(async () => {
  await pool.end();
  await (globalThis as { __competitionPool?: Pool }).__competitionPool?.end();
  if (created) await setup.query('DROP DATABASE "' + name + '"');
  await setup.end();
});

const read = (ids: string[], params = "") => getDb().transaction(async tx => {
  const query = parseParticipationQuery(new URLSearchParams(params), "list");
  const { metadata, selected } = await participationSnapshot(tx, ids, query, a);
  return { metadata, selected, rows: await getParticipationCompetitions(tx, ids, query, metadata.asOf) };
}, { isolationLevel: "repeatable read", accessMode: "read only" });

test("list and overview share scoped distinct counts without leaking raw identities", async () => {
  const list = await read([one, two, empty]);
  assert.equal(list.selected, 3);
  const overview = await read([one]);
  assert.deepEqual(list.rows.find(row => row.competitionId === one), overview.rows[0]);
  assert.deepEqual(overview.rows[0].counts, { recordCount: 4, participantCount: 2, platformParticipantCount: 2,
    teamRegistrationRecordCount: 4, teamCount: null, approvedParticipantCount: 1, unresolvedMemberRecordCount: 1 });
  assert.equal(overview.rows[0].populationCount, 3);
  assert.equal(overview.rows[0].platformParticipationRate, 2 / 3);
  assert.equal(overview.rows[0].entryPublishedAt, null);
  assert.equal(overview.metadata.coverage.identity, "partial");
  assert.equal((await read([empty])).rows[0].counts.teamCount, 0);
  assert.deepEqual((await read([])).rows, []);
  assert.equal((await read([one], "countingBasis=ever-submitted")).rows[0].counts.recordCount, 7);
  assert.equal((await read([one], "registrationStatus=withdrawn")).rows[0].counts.participantCount, 1);
  assert.equal((await read([one], "major=old")).rows[0].counts.participantCount, 1);
  assert.equal((await read([one], "populationGroup=true&major=new")).rows[0].counts.participantCount, 2);
  assert.doesNotMatch(JSON.stringify(overview), new RegExp([a, b, "synthetic-name", "example.invalid", "participant_key"].join("|")));
});

test("a stale drilldown snapshot rejects profile changes and a different competition", async () => {
  const { metadata } = await read([one]);
  const query = "snapshotToken=" + metadata.snapshotToken;
  await read([one], query + "&major=old");
  const stale = (e: unknown) => e instanceof ParticipationError && e.status === 409;
  await assert.rejects(read([two], query), stale);
  await pool.query('UPDATE "user" SET college=$1 WHERE id=$2', ["change", a]);
  await assert.rejects(read([one], query), stale);
});

test("distribution separates original academic groups from current cohort intersections", async () => {
  const query = parseParticipationQuery(new URLSearchParams(), "distribution");
  const { metadata } = await read([one]);
  const data = await getDb().transaction(tx => getParticipationDistributions(tx, [one, two, empty], query, metadata.asOf));
  const dist = data.get(one)!;
  for (const dimension of [dist.byGrade, dist.byMajor, dist.joint]) {
    assert.equal(dimension.reduce((sum, x) => sum + x.count, 0), 2);
    assert.equal(dimension.reduce((sum, x) => sum + x.share!, 0), 1);
    assert.equal(dimension.reduce((sum, x) => sum + x.rateNumerator, 0), 2);
    assert.equal(dimension.reduce((sum, x) => sum + x.populationCount, 0), 3);
    for (const group of dimension) {
      const filters = new URLSearchParams({ ...group.drilldownFilter, snapshotToken: metadata.snapshotToken });
      assert.ok(group.rateNumerator <= group.populationCount);
      assert.equal((await read([one], filters.toString())).rows[0].counts.participantCount, group.count);
      filters.set("populationGroup", "true");
      assert.equal((await read([one], filters.toString())).rows[0].counts.participantCount, group.rateNumerator);
    }
  }
  assert.equal(dist.byGrade[0].grade, "2024");
  assert.equal(dist.joint.find(row => row.major === "old")?.platformParticipationRate, null);
  assert.equal(dist.byMajor.find(row => row.major === "unknown")?.count, 1);
  assert.equal(dist.byMajor.find(row => row.major === "new")?.platformParticipationRate, 1);
  assert.equal(data.get(two)!.byGrade[0].count, 1);
  assert.equal(data.get(empty)!.byGrade[0].share, null);
  assert.equal(data.get(empty)!.byGrade[0].platformParticipationRate, 0);
  assert.doesNotMatch(JSON.stringify(dist), new RegExp([a, b, "synthetic-name", "example.invalid", "participant_key"].join("|")));
});
