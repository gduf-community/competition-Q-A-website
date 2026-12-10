import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { before, after, test } from "node:test";
import { Pool } from "pg";
import { S3Client, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { getPublicPortalGeneration } from "@/server/services/public-portal-service";
import { listVisibleAwards, getVisibleAwardById } from "@/server/repositories/award-showcase-repository";
import { getNoticeById } from "@/server/repositories/notice-repository";
import { getAssetReferences, getPublicAssetVersion, resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { storeRichTextContent, indexRichTextAssets } from "@/lib/storage/rich-text";
import { parseSearchQuery } from "@/lib/search";
import { searchCandidatesSQL, searchScoreSQL } from "@/lib/server/search-sql";
import { GET as assetGET, HEAD as assetHEAD } from "@/app/api/portal/assets/route";

const rawUrl = process.env.TEST_DATABASE_URL;
if (!rawUrl) throw new Error("Explicit loopback TEST_DATABASE_URL is required.");
const url = new URL(rawUrl);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search) throw new Error("Disposable loopback *_test DB required.");
const name = `public_perf_${randomUUID().replaceAll("-", "")}_test`;
const setup = new Pool({ connectionString: rawUrl });
url.pathname = "/" + name;
const pool = new Pool({ connectionString: url.toString() });
let created = false, storageRoot = "";
before(async () => {
  await setup.query(`CREATE DATABASE "${name}"`); created = true;
  storageRoot = await mkdtemp(path.join(tmpdir(), "public-performance-"));
  Object.assign(process.env, { DATABASE_URL: url.toString(), APP_DATA_MODE: "database", PG_SSL: "false",
    UPLOAD_LOCAL_DIR: storageRoot, UPLOAD_STORAGE_DRIVER: "local" });
  const directory = new URL("../../src/lib/db/migrations/", import.meta.url);
  const migrations = (await readdir(directory)).filter(file => file.endsWith(".sql")).sort();
  for (const file of [...migrations, ...migrations]) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN"); await client.query(await readFile(new URL(file, directory), "utf8")); await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw new Error(file, { cause: error }); }
    finally { client.release(); }
  }
});
after(async () => {
  const globals = globalThis as typeof globalThis & { __competitionPool?: Pool; __competitionDb?: unknown };
  await globals.__competitionPool?.end(); delete globals.__competitionPool; delete globals.__competitionDb;
  await pool.end();
  try { if (created) await setup.query(`DROP DATABASE "${name}"`); }
  finally {
    await setup.end();
    if (storageRoot && path.dirname(path.resolve(storageRoot)) === path.resolve(tmpdir()) && path.basename(storageRoot).startsWith("public-performance-")) await rm(storageRoot, { recursive: true, force: true });
  }
});

async function competition() {
  const id = randomUUID();
  await pool.query("INSERT INTO competition(id,slug,title,category,summary,department,status) VALUES($1::uuid,$1::text,'synthetic','synthetic','synthetic','synthetic','registration_open')", [id]);
  return id;
}

test("publication revisions are transactional, cover privacy and deadlines, and use indexed boundary lookups", async () => {
  const id = await competition();
  const original = await getPublicPortalGeneration("homepage");
  const client = await pool.connect();
  try {
    await client.query("BEGIN"); await client.query("UPDATE competition SET title='uncommitted' WHERE id=$1", [id]);
    assert.equal(await getPublicPortalGeneration("homepage"), original);
    await client.query("ROLLBACK"); assert.equal(await getPublicPortalGeneration("homepage"), original);
    await client.query("BEGIN"); await client.query("UPDATE competition SET title='committed' WHERE id=$1", [id]);
    await client.query("COMMIT"); assert.notEqual(await getPublicPortalGeneration("homepage"), original);
  } finally { client.release(); }
  const userId = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email,password_hash) VALUES($1,\'synthetic\',$2,\'synthetic\')', [userId, userId + "@invalid.test"]);
  const beforePrivacy = await getPublicPortalGeneration("hall-of-fame-level");
  await pool.query("INSERT INTO user_profile(user_id,public_show_avatar) VALUES($1,false)", [userId]);
  assert.notEqual(await getPublicPortalGeneration("hall-of-fame-level"), beforePrivacy);
  await pool.query("UPDATE competition SET registration_end_at=clock_timestamp()+interval '350 milliseconds' WHERE id=$1", [id]);
  const beforeDeadline = await getPublicPortalGeneration("homepage");
  await new Promise(resolve => setTimeout(resolve, 450));
  assert.notEqual(await getPublicPortalGeneration("homepage"), beforeDeadline);
  const indexes = await pool.query("SELECT indexname FROM pg_indexes WHERE indexname='competition_public_registration_boundary_idx'");
  assert.equal(indexes.rowCount, 1);
});

test("notice primary-key metadata and asset indexes skip unrelated bodies; legacy multi-image fallback reads each body once", async () => {
  const competitionId = await competition(), id = randomUUID();
  const keys = ["a.png", "b.png"].map(file => `uploads/public/notice/${competitionId}/${file}`);
  const html = keys.map(key => `<p><img src="/api/uploads?key=${encodeURIComponent(key)}" /></p>`).join("");
  const stored = await storeRichTextContent({ entityType: "notice", entityId: id, fieldName: "content", html });
  await pool.query("INSERT INTO competition_notice(id,competition_id,title,content,content_storage_key,status) VALUES($1,$2,'target',$3,$4,'published')", [id, competitionId, stored.plainText, stored.storageKey]);
  await pool.query("INSERT INTO competition_notice(competition_id,title,content,content_storage_key,status) VALUES($1,'unrelated','plain','uploads/private/rich_text/foreign/body.html','draft')", [competitionId]);
  assert.equal((await getNoticeById(id, { summary: true }))?.content, "");
  assert.equal(await getNoticeById(randomUUID()), undefined);
  assert.equal(await getNoticeById("missing-non-uuid"), undefined);
  await pool.query("DELETE FROM competition_notice WHERE title='unrelated'");
  const original = S3Client.prototype.send;
  let reads = 0, heads = 0, etag = '"object-v1"', missing = false;
  let afterHead: () => Promise<void> = async () => {};
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  Object.assign(process.env, { UPLOAD_STORAGE_DRIVER: "s3", S3_PROVIDER: "s3", S3_BUCKET: "synthetic", S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", S3_ENDPOINT: "http://127.0.0.1:1" });
  S3Client.prototype.send = (async (command: GetObjectCommand | HeadObjectCommand) => {
    if (command instanceof HeadObjectCommand) {
      if (missing) throw Object.assign(new Error("synthetic absent object"), { name: "NotFound" });
      heads++; await afterHead();
      return { ContentLength: png.length, ContentType: "image/png", ETag: etag, LastModified: new Date(0) };
    }
    assert.ok(command instanceof GetObjectCommand); reads++;
    const body = command.input.Key === stored.storageKey ? Buffer.from(stored.html) : png;
    return { Body: Readable.from([body]), ContentType: command.input.Key === stored.storageKey ? "text/html" : "image/png", ETag: etag, LastModified: new Date(0) };
  }) as typeof original;
  try {
    assert.equal((await getAssetReferences(keys[0])).length, 1); assert.equal(reads, 0);
    const version = await getPublicAssetVersion(keys[0]); assert.ok(version);
    const request = (method = "GET", tag?: string) => new Request(`http://fixture.invalid/api/portal/assets?key=${encodeURIComponent(keys[0])}&version=${version}`, {
      method, headers: tag ? { "if-none-match": tag } : {},
    });
    const first = await assetGET(request()); assert.equal(first.status, 200);
    assert.deepEqual(Buffer.from(await first.arrayBuffer()), png); assert.equal(reads, 1); assert.equal(heads, 0);
    const tag = first.headers.get("etag")!; assert.ok(tag);
    const repeat = await assetGET(request("GET", tag)); assert.equal(repeat.status, 304); assert.equal(reads, 1); assert.equal(heads, 1);
    const head = await assetHEAD(request("HEAD")); assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(png.length)); assert.equal((await head.arrayBuffer()).byteLength, 0); assert.equal(reads, 1);
    missing = true; assert.equal((await assetHEAD(request("HEAD"))).status, 404); missing = false;
    etag = '"object-v2"'; assert.equal((await assetGET(request("GET", tag))).status, 200); assert.equal(reads, 2);
    afterHead = async () => { await pool.query("UPDATE competition_notice SET status='withdrawn' WHERE id=$1", [id]); };
    assert.equal((await assetGET(request("GET", tag))).status, 404); assert.equal(reads, 2);
    await pool.query("UPDATE competition_notice SET status='published' WHERE id=$1", [id]); afterHead = async () => {};
    const current = await assetGET(request()); assert.equal(current.status, 200);
    const currentTag = current.headers.get("etag")!;
    for (const condition of [currentTag.replace(/^W\//, ""), `"other,opaque", ${currentTag}`, `, ${currentTag}, ,`, "*"]) {
      const bodyReads: number = reads;
      const cached = await assetGET(request("GET", condition));
      assert.equal(cached.status, 304, condition);
      assert.equal((await cached.arrayBuffer()).byteLength, 0);
      assert.equal(cached.headers.get("etag"), currentTag);
      assert.equal(reads, bodyReads, "valid304 must not read the OSS body");
    }
    for (const condition of [`*, ${currentTag}`, `"unclosed, ${currentTag}`, `${currentTag} garbage`, `w/${currentTag.replace(/^W\//, "")}`, `"bad tag", ${currentTag}`, `${currentTag}, invalid`]) {
      const bodyReads: number = reads;
      const fresh = await assetGET(request("GET", condition));
      assert.equal(fresh.status, 200, "invalid conditional list: " + condition);
      assert.deepEqual(Buffer.from(await fresh.arrayBuffer()), png);
      assert.equal(reads, bodyReads + 1);
    }
    // Exclude unrelated draft body from this legacy per-request grouping check.
    await pool.query("DELETE FROM competition_notice WHERE title='unrelated'");
    await pool.query("DELETE FROM rich_text_asset_projection WHERE content_storage_key=$1", [stored.storageKey]);
    reads = 0;
    const resolved = await resolvePublicAssetUrls({ content: stored.html });
    assert.equal((resolved.content.match(/\/api\/portal\/assets/g) ?? []).length, 2); assert.equal(reads, 1);
    await indexRichTextAssets(stored.storageKey!, stored.html); reads = 0;
    await resolvePublicAssetUrls({ content: stored.html }); assert.equal(reads, 0);
  } finally { S3Client.prototype.send = original; process.env.UPLOAD_STORAGE_DRIVER = "local"; }
});

test("normalized indexed candidates preserve exact/fuzzy rows and ranking on 10000 records", async () => {
  await pool.query(`INSERT INTO competition(id,slug,title,category,summary,department,status,competition_year,search_text)
    SELECT gen_random_uuid(), 'perf-'||n, title,'category','summary','department','registration_open',9910,
      jsonb_build_object('version',1,'fields',jsonb_build_object(
        'title',jsonb_build_object('source',title,'exact',title,'fuzzy',title),
        'category',jsonb_build_object('source','category','exact','category','fuzzy','category'),
        'department',jsonb_build_object('source','department','exact','department','fuzzy','department')))
    FROM (SELECT n, CASE WHEN n=7123 THEN 'rareperfneedle' ELSE 'synthetic entry '||n END AS title FROM generate_series(1,10000) n) fixture`);
  await pool.query("VACUUM (ANALYZE) competition");
  const fields = [{ key: "title", weight: 10 }, { key: "category", weight: 5 }, { key: "department", weight: 3 }];
  for (const mode of ["exact", "fuzzy"] as const) {
    const query = parseSearchQuery(new URLSearchParams({ q: "rareperfneedle", mode }));
    const score = searchScoreSQL(sql`search_text`, query, fields);
    const candidate = searchCandidatesSQL(sql`search_text`, query, fields);
    const baseline = sql`SELECT id,${score} AS score FROM competition WHERE competition_year=9910 AND ${score}>0 ORDER BY score DESC,id LIMIT 20`;
    const treatment = sql`SELECT id,${score} AS score FROM competition WHERE competition_year=9910 AND ${candidate} ORDER BY score DESC,id LIMIT 20`;
    const oldRows = (await getDb().execute(baseline)).rows, newRows = (await getDb().execute(treatment)).rows;
    assert.deepEqual(newRows, oldRows); assert.equal(newRows.length, 1);
    const oldPlan = (await getDb().execute(sql`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${baseline}`)).rows;
    const newPlan = (await getDb().execute(sql`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${treatment}`)).rows;
    console.log(JSON.stringify({ evidence: "indexed-public-search", mode, fixtureRows: 10000, resultRows: 1, oldPlan, newPlan }));
    assert.ok(JSON.stringify(newPlan).includes(`competition_search_title_${mode}_idx`));
  }
});

test("public award homepage and detail reject database, member and conversion failures instead of empty or missing results", async t => {
  assert.deepEqual(await listVisibleAwards(), []);
  assert.equal(await getVisibleAwardById(randomUUID()), null);
  const competitionId = await competition(), owner = randomUUID(), id = randomUUID();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'fault-fixture\',$2)', [owner, owner + "@invalid.test"]);
  await pool.query("INSERT INTO award_certificate(id,user_id,competition_id,competition_title,image_url,status,show_on_homepage) VALUES($1,$2,$3,'fault-fixture',$4,'approved',true)",
    [id, owner, competitionId, `uploads/public/award/${competitionId}/fixture.png`]);
  try {
    assert.equal((await listVisibleAwards()).length, 1);
    assert.equal((await getVisibleAwardById(id))?.id, id);
    for (const table of ["award_certificate", "award_certificate_member"]) {
      await pool.query(`ALTER TABLE ${table} RENAME TO unavailable_public_award_fixture`);
      try {
        await assert.rejects(listVisibleAwards());
        await assert.rejects(getVisibleAwardById(id));
      } finally { await pool.query(`ALTER TABLE unavailable_public_award_fixture RENAME TO ${table}`); }
      assert.equal((await getVisibleAwardById(id))?.id, id);
    }
    const failure = new Error("synthetic DTO conversion failure");
    const dates = t.mock.method(Date.prototype, "toISOString", () => { throw failure; });
    try { await assert.rejects(getVisibleAwardById(id), error => error === failure); }
    finally { dates.mock.restore(); }
    assert.equal((await getVisibleAwardById(id))?.id, id);
    await pool.query("UPDATE award_certificate SET status='pending' WHERE id=$1", [id]);
    assert.deepEqual(await listVisibleAwards(), []);
    assert.equal(await getVisibleAwardById(id), null);
  } finally {
    await pool.query("DELETE FROM award_certificate WHERE id=$1", [id]);
    await pool.query('DELETE FROM "user" WHERE id=$1', [owner]);
    await pool.query("DELETE FROM competition WHERE id=$1", [competitionId]);
  }
});

test("single award key plans retain shared references while bounding returned candidates", async t => {
  const competitionId = await competition(), userId = randomUUID(), db = getDb();
  await pool.query('INSERT INTO "user"(id,name,email) VALUES($1,\'synthetic\',$2)', [userId, userId + "@example.invalid"]);
  const key = `uploads/public/award/${competitionId}/target.png`;
  for (const count of [0, 10, 50, 200, 1000]) {
    await pool.query("DELETE FROM award_certificate WHERE competition_id=$1", [competitionId]);
    await pool.query(`INSERT INTO award_certificate(user_id,competition_id,competition_title,status,image_url)
      SELECT $1::uuid,$2::text,'synthetic','approved',CASE WHEN n<=2 THEN $3::text
      ELSE 'uploads/public/award/'||$2::text||'/other-'||n||'.png' END FROM generate_series(1,$4::int)n`, [userId, competitionId, key, count]);
    await pool.query("ANALYZE award_certificate");
    const captured: Parameters<typeof db.execute>[0][] = [], original = db.execute.bind(db);
    const mock = t.mock.method(db, "execute", (query: Parameters<typeof db.execute>[0]) => { captured.push(query); return original(query); });
    let references;
    try { references = await getAssetReferences(key); } finally { mock.mock.restore(); }
    assert.equal(captured.length, 1); assert.equal(references.length, count ? 2 : 0);
    const candidate = captured[0];
    assert.ok(typeof candidate !== "string");
    const control = sql`SELECT id::text,user_id::text AS owner,competition_id AS bucket,updated_at::text AS version,
      status='approved' AS eligible,ARRAY[image_url,image_thumb_url,image_large_url] AS images
      FROM award_certificate WHERE competition_id=${competitionId}`;
    const all = (await db.execute(control)).rows;
    assert.equal(all.length, count);
    const sourcePlan = (await db.execute(sql`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${candidate}`)).rows;
    const controlPlan = (await db.execute(sql`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${control}`)).rows;
    console.log(JSON.stringify({ evidence: "single-award-key-plan", awards: count, returnedCandidates: references.length,
      controlReturnedRows: all.length, control: "reconstructed all-in-competition projection; no claim of a new query rewrite", sourcePlan, controlPlan }));
  }
  const shared = await getPublicAssetVersion(key); assert.ok(shared);
  await pool.query("DELETE FROM award_certificate WHERE id=(SELECT id FROM award_certificate WHERE competition_id=$1 AND image_url=$2 LIMIT 1)", [competitionId, key]);
  assert.ok(await getPublicAssetVersion(key)); assert.notEqual(await getPublicAssetVersion(key), shared);
  await pool.query("UPDATE award_certificate SET status='pending' WHERE competition_id=$1 AND image_url=$2", [competitionId, key]);
  assert.equal(await getPublicAssetVersion(key), null);
});
