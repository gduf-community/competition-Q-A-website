import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import { uploadedFileExists } from "@/lib/storage/storage-driver";
import { headS3File, readS3File } from "@/lib/storage/s3-storage";

const bucket = "synthetic-bucket";
const storageKey = "uploads/public/competition/11111111-1111-4111-8111-111111111111/guide.txt";
const legacyPrimary = "uploads/competition/11111111-1111-4111-8111-111111111111/legacy.txt";
const legacyRaw = "competition/11111111-1111-4111-8111-111111111111/legacy.txt";
let server: ReturnType<typeof createServer>;
let origin = "";
const previous = { ...process.env };

before(async () => {
  server = createServer((request, response) => {
    const requestPath = request.url?.split("?")[0];
    if (requestPath === `/${bucket}/${legacyPrimary}`) {
      response.writeHead(404, { "content-type": "application/xml" });
      response.end("<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>");
      return;
    }
    if (requestPath === `/${bucket}/${legacyRaw}`) {
      response.writeHead(200, {
        "content-length": "13",
        "content-type": "text/plain",
        etag: '"legacy-etag"',
        "last-modified": new Date("2026-12-08T00:00:00.000Z").toUTCString(),
      });
      response.end(request.method === "HEAD" ? undefined : "legacy bytes\n");
      return;
    }
    if (request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    if (requestPath === `/${bucket}/${storageKey}`) {
      response.writeHead(200, {
        "content-length": "12",
        "content-type": "text/plain",
        etag: '"synthetic-etag"',
        "last-modified": new Date("2026-12-08T00:00:00.000Z").toUTCString(),
      });
      response.end();
      return;
    }
    response.writeHead(404, { "content-type": "application/xml" });
    response.end("<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("synthetic S3 did not start");
  origin = `http://127.0.0.1:${address.port}`;
  Object.assign(process.env, {
    UPLOAD_STORAGE_DRIVER: "s3",
    S3_PROVIDER: "s3",
    S3_BUCKET: bucket,
    S3_REGION: "us-east-1",
    S3_ACCESS_KEY_ID: "synthetic-access-key",
    S3_SECRET_ACCESS_KEY: "synthetic-secret-key",
    S3_ENDPOINT: origin,
    S3_FORCE_PATH_STYLE: "true",
  });
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  for (const key of Object.keys(process.env)) {
    if (!(key in previous)) delete process.env[key];
  }
  Object.assign(process.env, previous);
});

test("S3 existence uses HeadObject metadata and maps missing keys to false", async () => {
  const head = await headS3File(storageKey);
  assert.equal(head.sizeBytes, 12);
  assert.match(head.mimeType, /text\/plain/);
  assert.match(head.etag, /synthetic-etag/);
  assert.equal(head.lastModified.toISOString(), "2026-12-08T00:00:00.000Z");
  assert.equal(await uploadedFileExists(storageKey), true);
  assert.equal(await uploadedFileExists("uploads/public/competition/11111111-1111-4111-8111-111111111111/missing.txt"), false);
  assert.equal(await uploadedFileExists("not-a-storage-key"), false);
});

test("legacy competition S3 keys fall back to the raw legacy object path", async () => {
  const head = await headS3File(legacyPrimary);
  assert.equal(head.sizeBytes, 13);
  assert.match(head.etag, /legacy-etag/);
  assert.equal(await uploadedFileExists(legacyPrimary), true);
  const file = await readS3File(legacyPrimary);
  assert.equal(file.toString("utf8"), "legacy bytes\n");
  assert.equal(await uploadedFileExists("uploads/competition/11111111-1111-4111-8111-111111111111/missing.txt"), false);
});
