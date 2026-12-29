import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { getDb } from "@/lib/db/client";
import { parseSearchQuery } from "@/lib/search";
import { listAnswerPage, listAnswersByQuestion } from "@/server/repositories/answer-repository";
import { countCommentsByAnswer, listCommentPage, listCommentsByQuestion } from "@/server/repositories/question-comment-repository";
import { countPublishedClubContentsByType, listPublishedClubContents } from "@/server/repositories/club-repository";
import { listPublicCalendar, searchPublicCompetitions } from "@/server/repositories/competition-repository";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("TEST_DATABASE_URL is required for disposable public paging regression.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
  !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw new Error("Use an explicit loopback PostgreSQL *_test database.");
const databaseName = `public_paging_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl });
url.pathname = `/${databaseName}`;
const pool = new Pool({ connectionString: url.toString() });
let created = false;
before(async () => {
  await setup.query(`CREATE DATABASE "${databaseName}"`); created = true;
  process.env.DATABASE_URL = url.toString(); process.env.PG_SSL = "false";
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter(file => file.endsWith(".sql")).sort()) {
    await pool.query(await readFile(new URL(file, directory), "utf8"));
  }
});
after(async () => {
  await (getDb().$client as Pool).end();
  await pool.end();
  try { if (created) await setup.query(`DROP DATABASE "${databaseName}"`); }
  finally { await setup.end(); }
});

test("answer and direct-child comment pages stay bounded, stable, and retain access to every thread", async () => {
  const author = randomUUID(), competition = randomUUID(), question = randomUUID(), otherQuestion = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'合成作者\',$2)', [author, `${author}@example.invalid`]);
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'分页测试','测试','测试','测试','upcoming')", [competition]);
  for (const id of [question, otherQuestion]) await pool.query("INSERT INTO question(id,competition_id,author_id,title,body) VALUES($1,$2,$3,'合成问题','合成公开正文')", [id, competition, author]);
  await pool.query("INSERT INTO answer(question_id,author_id,body,created_at) SELECT $1,$2,repeat('合成回答',1000),'2026-01-01' FROM generate_series(1,53)", [question, author]);
  const accepted = (await pool.query("SELECT id FROM answer WHERE question_id=$1 ORDER BY id DESC LIMIT 1", [question])).rows[0].id as string;
  await pool.query("UPDATE answer SET is_accepted=true WHERE id=$1", [accepted]);
  const pages = await Promise.all([1, 2, 3, 4].map(page => listAnswerPage(question, page, 20)));
  assert.deepEqual(pages.map(page => page.answers.length), [20, 20, 13, 0]);
  assert.deepEqual(pages.map(page => page.total), [53, 53, 53, 53]);
  assert.equal(pages[0].answers[0].id, accepted);
  assert.equal(new Set(pages.flatMap(page => page.answers.map(answer => answer.id))).size, 53);
  assert.deepEqual((await listAnswerPage(question, 2, 20)).answers, pages[1].answers);
  assert.equal((await listAnswersByQuestion(question)).length, 53);

  await pool.query("INSERT INTO question_comment(question_id,author_id,body,created_at) SELECT $1,$2,repeat('合成评论',500),'2026-01-01' FROM generate_series(1,51)", [question, author]);
  const roots = await Promise.all([1, 2, 3].map(page => listCommentPage(question, null, null, page, 20)));
  assert.deepEqual(roots.map(page => page.comments.length), [20, 20, 11]);
  assert.equal(new Set(roots.flatMap(page => page.comments.map(comment => comment.id))).size, 51);
  const parent = roots[0].comments[0].id;
  await pool.query("INSERT INTO question_comment(question_id,author_id,parent_id,depth,body) SELECT $1,$2,$3,1,'直接回复' FROM generate_series(1,31)", [question, author, parent]);
  const childPages = await Promise.all([1, 2].map(page => listCommentPage(question, null, parent, page, 20)));
  assert.deepEqual(childPages.map(page => page.comments.length), [20, 11]);
  assert.equal(new Set(childPages.flatMap(page => page.comments.map(comment => comment.id))).size, 31);
  const child = childPages[0].comments[0].id;
  await pool.query("INSERT INTO question_comment(question_id,author_id,parent_id,depth,body) VALUES($1,$2,$3,2,'下一层回复')", [question, author, child]);
  assert.equal((await listCommentPage(question, null, child, 1, 20)).comments.length, 1);
  assert.equal((await listCommentPage(question, null, null, 1, 20)).replyCounts[parent], 31);
  await pool.query("INSERT INTO question_comment(question_id,answer_id,author_id,body) VALUES($1,$2,$3,'回答评论'),($4,null,$3,'其它问题评论')", [question, accepted, author, otherQuestion]);
  assert.equal((await listCommentPage(question, accepted, null, 1, 20)).comments.length, 1);
  assert.deepEqual(await countCommentsByAnswer(question, [accepted]), { question: 83, [accepted]: 1 });
  assert.equal((await listCommentsByQuestion(question)).length, 84);
});

test("club overview counts only published types and pages summaries without hydrating body objects", async () => {
  const author = randomUUID(), slug = `public-${randomUUID()}`;
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'合成作者\',$2)', [author, `${author}@example.invalid`]);
  await pool.query("INSERT INTO club_content(club_slug,author_id,content_type,title,content,content_storage_key,status,published_at) SELECT $1,$2,'activity','活动-'||n,'正文','invalid-body-reference','published','2026-01-01' FROM generate_series(1,51) n", [slug, author]);
  await pool.query("INSERT INTO club_content(club_slug,author_id,content_type,title,content,status) VALUES($1,$2,'announcement','公开公告','正文','published'),($1,$2,'activity','草稿','正文','draft')", [slug, author]);
  assert.deepEqual(await countPublishedClubContentsByType(slug), { recruitment: 0, activity: 51, announcement: 1, event_summary: 0 });
  const pages = await Promise.all([0, 20, 40].map(offset => listPublishedClubContents(slug, "activity", 20, offset)));
  assert.deepEqual(pages.map(page => page.length), [20, 20, 11]);
  assert.equal(new Set(pages.flatMap(page => page.map(item => item.id))).size, 51);
  assert.ok(pages.flat().every(item => !("content" in item)));
});

test("latest year is explicit, returns its resolved value, and leaves the legacy all-year scope intact", async () => {
  for (const year of [9996, 9997]) {
    const id = randomUUID();
    await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year) VALUES($1::uuid,$1::text,$2,'测试','测试','测试','upcoming',$3)", [id, `年份测试${year}`, year]);
  }
  const query = parseSearchQuery(new URLSearchParams());
  const latest = await searchPublicCompetitions(query, { defaultYear: "latest" });
  assert.equal(latest.resolvedYear, 9997);
  assert.ok(latest.items.every(hit => hit.item.competitionYear === 9997));
  assert.equal((await searchPublicCompetitions(query)).resolvedYear, null);
  const explicit = await searchPublicCompetitions(query, { defaultYear: "latest", year: 9996 });
  assert.equal(explicit.resolvedYear, 9996);
  assert.equal(explicit.total, 1);
});

test("public calendar groups milestones by Shanghai month, excluding drafts, archives and private fields", async () => {
  const id = randomUUID(), second = randomUUID();
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,
      registration_start_at,registration_end_at,event_start_at,event_end_at) VALUES
    ($1::uuid,$1::text,'跨年','测试','测试','测试','upcoming',
      '2095-12-31 15:59Z','2095-12-31 16:00Z','2096-01-01 05:00Z','2096-01-31 16:00Z'),
    ($2::uuid,$2::text,'同日','测试','测试','测试','upcoming',null,null,'2096-01-01 01:00Z',null),
    (gen_random_uuid(),'draft','草稿','测试','测试','测试','draft',null,null,'2096-01-01 01:00Z',null),
    (gen_random_uuid(),'archived','归档','测试','测试','测试','archived',null,null,'2096-01-01 01:00Z',null)`, [id, second]);
  assert.deepEqual(await listPublicCalendar("2096-01"), [
    { id, title: "跨年", kind: "registrationEndAt", at: "2095-12-31T16:00:00.000Z" },
    { id: second, title: "同日", kind: "eventStartAt", at: "2096-01-01T01:00:00.000Z" },
    { id, title: "跨年", kind: "eventStartAt", at: "2096-01-01T05:00:00.000Z" },
  ]);
  assert.deepEqual((await listPublicCalendar("2095-12")).map(event => event.kind), ["registrationStartAt"]);
  assert.deepEqual((await listPublicCalendar("2096-02")).map(event => event.kind), ["eventEndAt"]);
  assert.deepEqual(await listPublicCalendar("2096-03"), []);
});
