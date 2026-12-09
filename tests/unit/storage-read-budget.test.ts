import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { getEventListeners } from "node:events";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readStorageBody } from "@/lib/storage/read-body";
import { getS3Client, readS3FileWithMetadata } from "@/lib/storage/s3-storage";
import { readLocalFileWithMetadata } from "@/lib/storage/local-storage";

let mode = "normal", requests = 0, closed = 0;
const server = createServer((_request, response) => {
  requests++;
  response.on("close", () => closed++);
  response.setHeader("ETag", '"fixture"');
  response.setHeader("Last-Modified", new Date(0).toUTCString());
  response.setHeader("Content-Type", "image/png");
  if (mode === "declared-large") response.setHeader("Content-Length", "1000000");
  response.write(Buffer.alloc(8, 1));
  if (mode !== "stalled") response.end(Buffer.alloc(8, 2));
});
const saved = new Map<string, string | undefined>();
before(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const env = { S3_PROVIDER: "s3", S3_ENDPOINT: `http://127.0.0.1:${address.port}`, S3_REGION: "us-east-1", S3_BUCKET: "synthetic",
    S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic", AWS_MAX_ATTEMPTS: "1" };
  for (const [key, value] of Object.entries(env)) { saved.set(key, process.env[key]); process.env[key] = value; }
});
after(async () => {
  getS3Client().destroy(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});
const key = "uploads/public/award/fixture/image.png";

test("bounded body reads accept the exact budget and destroy oversized or cancelled streams", async () => {
  const source = Readable.from([Buffer.from("one"), Buffer.from("two")]);
  assert.equal((await readStorageBody(source, undefined, 6)).toString(), "onetwo");
  assert.equal(source.destroyed, true);
  const oversized = Readable.from([Buffer.alloc(4), Buffer.alloc(4)]);
  await assert.rejects(readStorageBody(oversized, undefined, 7), /exceeds read limit/);
  assert.equal(oversized.destroyed, true);
  const stalled = new Readable({ read() {} });
  const controller = new AbortController();
  const pending = readStorageBody(stalled, controller.signal, 16);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(stalled.destroyed, true);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  const invalid = Readable.from([Buffer.alloc(1)]);
  await assert.rejects(readStorageBody(invalid, undefined, Number.NaN), /Invalid stored file read limit/);
  assert.equal(invalid.destroyed, true);
});

test("real S3 HTTP reads stop oversized chunked and declared bodies and close on cancellation", async () => {
  mode = "normal";
  const read = await readS3FileWithMetadata(key, undefined, 16);
  assert.equal(read.file.length, 16);
  assert.equal(read.metadata.sizeBytes, 16);
  await assert.rejects(readS3FileWithMetadata(key, undefined, 15), /exceeds read limit/);
  mode = "declared-large";
  await assert.rejects(readS3FileWithMetadata(key, undefined, 16), /read limit/);
  mode = "stalled";
  const controller = new AbortController();
  const before = requests;
  const pending = readS3FileWithMetadata(key, controller.signal, 16);
  for (let i = 0; requests === before && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(requests, before + 1);
  controller.abort();
  await assert.rejects(pending);
  for (let i = 0; closed < requests && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(closed, requests);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});

test("local metadata reads enforce the same budget and leave the file removable after errors", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "asset-read-budget-"));
  const previous = process.env.UPLOAD_LOCAL_DIR;
  process.env.UPLOAD_LOCAL_DIR = directory;
  try {
    const parent = path.join(directory, "public", "award", "fixture");
    await mkdir(parent, { recursive: true });
    await writeFile(path.join(parent, "image.png"), Buffer.alloc(16, 1));
    assert.equal((await readLocalFileWithMetadata(key, undefined, 16)).file.length, 16);
    await assert.rejects(readLocalFileWithMetadata(key, undefined, 15), /read limit/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(readLocalFileWithMetadata(key, controller.signal, 16), { name: "AbortError" });
  } finally {
    if (previous === undefined) delete process.env.UPLOAD_LOCAL_DIR; else process.env.UPLOAD_LOCAL_DIR = previous;
    assert.equal(path.dirname(directory), path.resolve(tmpdir()));
    assert.ok(path.basename(directory).startsWith("asset-read-budget-"));
    await rm(directory, { recursive: true, force: true });
  }
});
