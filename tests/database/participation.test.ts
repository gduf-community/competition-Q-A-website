import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { parseParticipationQuery, ParticipationError } from "@/lib/admin/participation-query";
import { getParticipationCompetitions, participationSnapshot } from "@/server/repositories/participation-repository";

import { getParticipationDistributions } from "@/server/repositories/participation-distribution";

import { getParticipationTrend, getParticipationLifecycle } from "@/server/repositories/participation-trend";

import { getParticipationComparison } from "@/server/repositories/participation-compare";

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

const origin = Date.parse("2025-04-01T16:00:00Z"); // Shanghai midnight
const time = (hours: number) => new Date(origin + hours * 3_600_000).toISOString();
const trend = (id: string, params = "", asOf = time(120)) => getDb().transaction(tx =>
  getParticipationTrend(tx, id, parseParticipationQuery(new URLSearchParams(params), "trend"), asOf));

async function windowAt(id: string, episode: string, version: number, start: number, end: number) {
  await pool.query("UPDATE competition_registration_window SET effective_to=$2 WHERE competition_id=$1 AND effective_to IS NULL", [id, time(start)]);
  await pool.query(`INSERT INTO competition_registration_window(competition_id,episode_id,window_version,start_at,end_at,effective_from,source,reason)
    VALUES($1,$2,$3,$4,$5,$4,'live','synthetic')`, [id, episode, version, time(start), time(end)]);
}

async function sampleCompetition() {
  const id = randomUUID();
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,registration_mode,status,registration_start_at,registration_end_at)
    VALUES($1::uuid,$1::text,'synthetic','math','summary','dept','team','finished',$2,$3)`, [id, time(1), time(96)]);
  const form = (await pool.query("INSERT INTO registration_form(competition_id) VALUES($1) RETURNING id", [id])).rows[0].id;
  const version = (await pool.query("INSERT INTO registration_form_version(form_id,version_no) VALUES($1,1) RETURNING id", [form])).rows[0].id;
  const publish = () => pool.query(`INSERT INTO competition_registration_publication(competition_id,occurred_at,source,confidence,reason)
    VALUES($1,$2,'status-transition','confirmed','synthetic')`, [id, time(0)]);
  const register = async (user: string, when: number, member?: string) => {
    const snap = { userId: user, accountKind: "student", major: "old", grade: "2024级" };
    const registration = (await pool.query(`INSERT INTO registration(registration_no,competition_id,applicant_user_id,apply_mode,
      status,revision_no,form_version_id,payload_json,submitted_at,applicant_snapshot_json)
      VALUES($1,$2,$3,'team','submitted',1,$4,$5,$6,$7) RETURNING id`,
      [randomUUID().replaceAll("-", ""), id, user, version, { selectedSubTrack: randomUUID() }, time(when), snap])).rows[0].id;
    let rev = 0, previous = "submitted";
    const event = async (action: string, status: string, at: number, key?: string) => {
      if (action === "submit" || action === "resubmit") {
        await pool.query(`INSERT INTO registration_revision(registration_id,revision_no,action_type,
          applicant_snapshot_json,team_snapshot_json,form_version_id,created_by,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [registration, ++rev, action, snap,
          JSON.stringify(key ? [{ memberRole: "member", grade: "2025", major: "new" }] : []), version, user, time(at)]);
        if (key) await pool.query(`UPDATE registration_participant SET verified_student_key=$3,participant_key='student:'||$3::uuid::text,
          identity_trust='verified',identity_source='manual-verification'
          WHERE registration_id=$1 AND revision_no=$2 AND member_role='member'`, [registration, rev, key]);
      }
      await pool.query(`INSERT INTO registration_audit_log(registration_id,revision_no,from_status,to_status,
        action,operator_role,comment,created_at) VALUES($1,$2,$3,$4,$5,'student_user','synthetic',$6)`,
        [registration, rev, previous, status, action, time(at)]);
      await pool.query("UPDATE registration SET revision_no=$2,status=$3 WHERE id=$1", [registration, rev, status]);
      previous = status;
    };
    await event("submit", "submitted", when, member);
    return event;
  };
  return { id, publish, register };
}

test("trend replays withdrawals, replacements, parallel tracks and ties at Shanghai midnight", async () => {
  const { id, publish, register } = await sampleCompetition();
  await publish();
  const episode = randomUUID();
  await windowAt(id, episode, 1, 1, 96);
  const first = await register(a, 1, randomUUID());
  await first("withdraw", "withdrawn", 24);
  const second = await register(b, 24);
  await second("withdraw", "withdrawn", 25);
  await first("resubmit", "submitted", 48, randomUUID());
  await first("approve", "approved", 48);
  await register(a, 96);
  const data = await trend(id, "groupBy=grade");
  assert.equal(data.historyComplete, true);
  assert.deepEqual(data.daily.map(p => [p.date,p.added,p.cumulative,p.effective]), [
    ["2025-04-02",2,2,2],["2025-04-03",1,3,0],["2025-04-04",1,4,2],["2025-04-05",0,4,2],["2025-04-06",0,4,2],
  ]);
  assert.equal(data.daily.at(-1)?.effective, (await read([id])).rows[0].counts.participantCount);
  assert.equal(data.daily.at(-1)?.cumulative, (await read([id],"countingBasis=ever-submitted")).rows[0].counts.participantCount);
  for (const point of data.daily) {
    const filter = new URLSearchParams(point.drilldownFilter);
    assert.equal((await read([id],filter.toString())).rows[0].counts.participantCount,point.added);
  }
  assert.deepEqual(data.lifecycle[0], { tau: 0, count: 2, fraction: 0.5 });
  assert.deepEqual(data.lifecycle.at(-1), { tau: 1, count: 4, fraction: 1 });
  assert.ok(data.lifecycle.every((p,i) => !i || p.count>=data.lifecycle[i-1].count));
  assert.equal(data.lag.sampleSize, 4);
  assert.equal(data.lag.medianHours, 12.5);
  assert.deepEqual(data.lag.groups.map(g => [g.label,g.sampleSize,g.medianHours]), [["2024",2,12.5],["2025",2,24.5]]);
  assert.deepEqual(data.lag.buckets.map(b => b.count), [3,1,0]);
  assert.deepEqual([data.after24h.value,data.after72h.value,data.last24h.value], [3,4,0]);
  assert.doesNotMatch(JSON.stringify(data),new RegExp([a,b,"user:","student:","synthetic-name","applicant"].join("|")));
  const cut = await trend(id,"to="+encodeURIComponent(time(24.5)));
  assert.equal(cut.daily.at(-1)?.effective,1);
  assert.ok(cut.lifecycle.every(p => p.tau<0.25 && p.fraction===null));
  const incomplete = await trend(id,"",time(36));
  assert.equal(incomplete.after72h.status,"incomplete");
  assert.equal(incomplete.last24h.status,"incomplete");
  assert.equal(incomplete.lifecycle.at(-1)?.count,3);
  assert.ok(incomplete.lifecycle.every(p => p.tau<1 && p.fraction===null));
});

test("trend separates first-ever, selected window, exact deadline, extension and reopening", async () => {
  const { id, publish, register } = await sampleCompetition();
  const old = randomUUID(), reopened = randomUUID();
  await windowAt(id,old,1,1,12);
  await register(a,-1);
  await register(a,2);
  await register(b,12);
  await register(mixed,96);
  const unknown = await trend(id);
  assert.equal(unknown.entryPublishedAt,null);
  assert.equal(unknown.anomalies.beforePublication,null);
  assert.equal(unknown.lag.medianHours,null);
  assert.equal(unknown.after24h.status,"unavailable");
  assert.equal(unknown.daily.at(-1)?.cumulative,3);
  await publish();
  await windowAt(id,old,2,1,96);
  await windowAt(id,reopened,1,100,120);
  const short = await trend(id,"episodeId="+old+"&windowVersion=1");
  assert.equal(short.lifecycle.at(-1)?.count,2);
  assert.equal(short.after24h.status,"incomplete");
  assert.equal(short.last24h.status,"incomplete");
  assert.deepEqual(short.anomalies,{ beforePublication: 1, outsideWindow: 2, reversedWindow: false });
  assert.equal(short.daily.at(-1)?.cumulative,2);
  const extension = await trend(id,"episodeId="+old);
  assert.equal(extension.recalculated,true);
  assert.equal(extension.lifecycle.at(-1)?.count,3);
  assert.equal(extension.last24h.value,1);
  const current = await trend(id);
  assert.equal(current.episodeId,reopened);
  assert.equal(current.availableWindows.length,3);
  assert.ok(current.lifecycle.every(p => p.count===0 && p.fraction===null));
  await assert.rejects(trend(id,"episodeId="+randomUUID()),(e: unknown) => e instanceof ParticipationError && e.status===404);
  const curves = await getDb().transaction(tx => getParticipationLifecycle(tx,[id,one],
    parseParticipationQuery(new URLSearchParams(),"compare"),time(120)));
  assert.deepEqual(curves.get(id),current.lifecycle);
  assert.equal(curves.get(one)?.at(-1)?.count,2);
  assert.equal(curves.get(one)?.at(-1)?.fraction,null);
});

test("trend marks missing audit or invalid windows and refuses excessive spans", async () => {
  const historical = await trend(one);
  assert.ok(historical.daily.length && historical.daily.every(p => p.effective===null));
  assert.equal(historical.historyComplete,false);
  const { id, publish } = await sampleCompetition();
  await publish();
  await pool.query("UPDATE competition SET registration_end_at=registration_start_at WHERE id=$1",[id]);
  const reversed = await trend(id);
  assert.equal(reversed.anomalies.reversedWindow,true);
  assert.deepEqual(reversed.lifecycle,[]);
  await windowAt(id,randomUUID(),1,1,110000);
  await assert.rejects(trend(id,"","2040-01-01T00:00Z"),(e: unknown) => e instanceof ParticipationError && e.status===413);
});

test("trend refuses group overflow rather than dropping labels", async () => {
  const { id, publish, register } = await sampleCompetition();
  await publish();
  await register(a,1);
  await pool.query(`INSERT INTO registration_participant(registration_id,revision_id,revision_no,source_slot,participant_key,
    verified_student_key,member_role,identity_trust,identity_source,academic_snapshot_json,observed_at,submitted_at)
    SELECT p.registration_id,p.revision_id,p.revision_no,'team:'||i,'student:'||key,key,'member','verified','synthetic',
      jsonb_build_object('major','major-'||i),p.observed_at,p.submitted_at
    FROM registration_participant p JOIN registration r ON p.registration_id=r.id
    CROSS JOIN (SELECT i,gen_random_uuid() AS key FROM generate_series(1,500) i) members
    WHERE r.competition_id=$1`,[id]);
  const limited = (e: unknown) => e instanceof ParticipationError && e.status===413;
  await assert.rejects(trend(id,"groupBy=major"),limited);
  await assert.rejects(getDb().transaction(tx => getParticipationLifecycle(tx,Array(11).fill(id),
    parseParticipationQuery(new URLSearchParams(),"compare"),time(120))),limited);
});

test("participation P0 measures real repository statements before and after set difference",
  { skip: process.env.TEST_PARTICIPATION_BENCHMARK !== "1" }, async t => {
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { id, publish } = await sampleCompetition();
      await publish();
      await windowAt(id, randomUUID(), 1, 1, 96);
      ids.push(id);
    }
    const { benchmarkParticipation } = await import("./participation-performance");
    await benchmarkParticipation(t, target, ids);
  });

test("late, duplicate, withdrawn and revised-window facts invalidate snapshots and match direct SQL", async () => {
  const { id, publish, register } = await sampleCompetition();
  const episode = randomUUID();
  await windowAt(id, episode, 1, 1, 24);
  let token = "";
  const compare = async () => {
    const current = await read([id]);
    if (token) {
      await assert.rejects(read([id], "snapshotToken=" + token), (e: unknown) => e instanceof ParticipationError && e.status === 409);
    }
    token = current.metadata.snapshotToken;
    const ever = await read([id], "countingBasis=ever-submitted");
    const data = await trend(id);
    const { rows: [original] } = await pool.query(`SELECT count(DISTINCT p.participant_key)::int AS ever,
      count(DISTINCT p.participant_key) FILTER (WHERE p.submitted_at BETWEEN w.start_at AND w.end_at)::int AS inside,
      count(DISTINCT p.participant_key) FILTER (WHERE r.status IN ('submitted','approved')
        AND p.revision_no=r.revision_no)::int AS active
      FROM registration r JOIN registration_participant p ON p.registration_id=r.id
      JOIN competition_registration_window w ON w.competition_id=r.competition_id AND w.effective_to IS NULL
      WHERE r.competition_id=$1 AND p.identity_trust='verified' AND p.member_role<>'advisor'`, [id]);
    assert.equal(current.rows[0].counts.participantCount, original.active);
    assert.equal(data.daily.at(-1)?.effective, original.active);
    assert.equal(ever.rows[0].counts.participantCount, original.ever);
    assert.equal(data.daily.at(-1)?.cumulative, original.ever);
    assert.equal(data.lifecycle.at(-1)?.count, original.inside);
  };
  const event = await register(a, 36);
  await compare();
  await publish();
  await compare();
  await register(b, 12);
  await compare();
  await register(b, 14);
  await compare();
  await event("withdraw", "withdrawn", 40);
  await compare();
  await windowAt(id, episode, 2, 1, 48);
  await compare();
});

test("comparison uses the single-competition counts, lifecycle and cohort for every selected id", async () => {
  const finished = await sampleCompetition(), open = await sampleCompetition();
  for (const [sample, end] of [[finished, 48], [open, 240]] as const) {
    await sample.publish();
    await windowAt(sample.id, randomUUID(), 1, 1, end);
    const event = await sample.register(a, 2);
    if (sample === finished) await event("withdraw", "withdrawn", 3);
  }
  const ids = [open.id, finished.id, one, empty];
  const q = parseParticipationQuery(new URLSearchParams(), "compare");
  await getDb().transaction(async tx => {
    const result = await getParticipationComparison(tx, ids, q, time(120));
    assert.deepEqual(result.map(c => c.competitionId), ids);
    for (const row of result) {
      const id = row.competitionId;
      const [single] = await getParticipationCompetitions(tx, [id], q, time(120));
      assert.deepEqual(row.counts, single.counts);
      assert.equal(row.platformParticipationRate, single.platformParticipationRate);
      assert.deepEqual(row.lifecycle, (await getParticipationLifecycle(tx, [id], q, time(120))).get(id));
      assert.deepEqual(row.distribution, (await getParticipationDistributions(tx, [id], q, time(120))).get(id));
      assert.ok(row.lifecycle.length <= 101);
    }
    assert.ok(result[0].lifecycle.every(point => point.tau <= 0.5 && point.fraction === null));
    assert.equal(result[1].counts.participantCount, 0);
    assert.equal(result[1].lifecycle.at(-1)?.fraction, 1);
    assert.equal(result[1].coverage.history, "complete");
    assert.equal(result[2].coverage.identity, "partial");
    assert.equal(result[3].counts.recordCount, 0);
    assert.doesNotMatch(JSON.stringify(result), new RegExp([a,b,"synthetic-name","participant_key"].join("|")));
    await assert.rejects(getParticipationComparison(tx, ids, { ...q, episodeId: randomUUID() }, time(120)), ParticipationError);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
});

async function benchmarkFixtures(count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const { id, publish } = await sampleCompetition();
    await publish();
    await windowAt(id, randomUUID(), 1, 1, 96 + i * 12);
    ids.push(id);
  }
  return ids;
}

test("participation P1 measures a mixed 10-competition comparison batch",
  { skip: process.env.TEST_PARTICIPATION_BENCHMARK !== "1" }, async t => {
    const { benchmarkComparison } = await import("./participation-multi-performance");
    await benchmarkComparison(t, pool, await benchmarkFixtures(10));
  });

test("participation P2 measures 20 competitions, all 190 pairs and one paged intersection",
  { skip: process.env.TEST_PARTICIPATION_BENCHMARK !== "1" }, async t => {
    const { benchmarkRelations } = await import("./participation-multi-performance");
    await benchmarkRelations(t, pool, await benchmarkFixtures(20));
  });
