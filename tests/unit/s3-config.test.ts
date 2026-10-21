import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { saveS3File } from "@/lib/storage/s3-storage";
import { Readable } from "node:stream";
import { S3Client, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { resolveS3Config } from "@/lib/storage/s3-config";

const credentials = { S3_BUCKET: "synthetic-bucket", S3_REGION: "cn-hangzhou", S3_ACCESS_KEY_ID: "synthetic", S3_SECRET_ACCESS_KEY: "synthetic-secret" };
test("S3/MinIO keeps legacy path addressing and optional checksum defaults", () => {
  const { clientConfig } = resolveS3Config({ ...credentials, S3_ENDPOINT: "http://127.0.0.1:9000" });
  assert.equal(clientConfig.forcePathStyle, true);
  assert.equal(clientConfig.requestChecksumCalculation, undefined);
  assert.equal(resolveS3Config({ ...credentials, S3_FORCE_PATH_STYLE: "false" }).clientConfig.forcePathStyle, false);
});
test("OSS rejects path addressing, mismatched regions, HTTP and non-compatible endpoints without echoing credentials", () => {
  const base = { ...credentials, S3_PROVIDER: "oss", S3_ENDPOINT: "https://s3.oss-cn-hangzhou-internal.aliyuncs.com" };
  assert.equal(resolveS3Config(base).clientConfig.forcePathStyle, false);
  for (const patch of [
    { S3_FORCE_PATH_STYLE: "true" }, { S3_FORCE_PATH_STYLE: "typo" }, { S3_REGION: "cn-beijing" },
    { S3_ENDPOINT: "http://s3.oss-cn-hangzhou.aliyuncs.com" },
    { S3_ENDPOINT: "https://oss-cn-hangzhou.aliyuncs.com" },
    { S3_ENDPOINT: "https://secret:secret@s3.oss-cn-hangzhou.aliyuncs.com" },
    { S3_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com/path" }, { S3_BUCKET: "bad.bucket" },
  ]) assert.throws(() => resolveS3Config({ ...base, ...patch }), error => error instanceof Error && !error.message.includes("secret"));
  assert.throws(() => resolveS3Config({ ...credentials, S3_PROVIDER: "unknown" }));
});
test("locked SDK serializes OSS virtual-host PUT/GET and region signature without a network call", async () => {
  const config = resolveS3Config({ ...credentials, S3_PROVIDER: "oss", S3_ENDPOINT: "https://s3.oss-cn-hangzhou-internal.aliyuncs.com" });
  const requests: { hostname: string; path: string; headers: Record<string, string>; method: string }[] = [];
  const client = new S3Client({ ...config.clientConfig, requestHandler: {
    async handle(request: { hostname: string; path: string; headers: Record<string, string>; method: string }) {
      requests.push(request);
      return { response: { statusCode: 200, headers: {}, body: Readable.from([Buffer.from("synthetic")]) } };
    },
  } });
  try {
    await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: "uploads/private/test/file.txt", Body: Buffer.from("synthetic"), ContentMD5: "cf6pX5AqRXE8oI2lFxx/3A==" }));
    const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: "uploads/private/test/file.txt" }));
    assert.equal(await response.Body?.transformToString(), "synthetic");
    for (const request of requests) {
      assert.equal(request.hostname, "synthetic-bucket.s3.oss-cn-hangzhou-internal.aliyuncs.com");
      assert.equal(request.path, "/uploads/private/test/file.txt");
      assert.match(request.headers.authorization, /cn-hangzhou\/s3\/aws4_request/);
      assert.equal(request.headers["x-amz-checksum-mode"], undefined);
      assert.equal(request.headers["x-amz-checksum-crc32"], undefined);
    }
    assert.equal(requests[0].headers["content-md5"], "cf6pX5AqRXE8oI2lFxx/3A==");
  } finally { client.destroy(); }
});

test("application OSS upload preserves object namespace and includes content integrity metadata", async t => {
  const env = { ...credentials, S3_PROVIDER: "oss", S3_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com", S3_OBJECT_PREFIX: "legacy", S3_FORCE_PATH_STYLE: "false" };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  let captured: PutObjectCommand | undefined;
  t.mock.method(S3Client.prototype, "send", async (command: PutObjectCommand) => { captured = command; return {}; });
  const bytes = Buffer.from("synthetic image bytes");
  const result = await saveS3File({ file: new File([bytes], "sample.png", { type: "image/png" }), scope: "avatar" });
  assert.ok(captured);
  assert.equal(captured.input.Bucket, "synthetic-bucket");
  assert.match(result.storageKey, /^legacy\/private\/avatar\/common\//);
  assert.equal(captured.input.Key, result.storageKey);
  assert.equal(captured.input.ContentMD5, createHash("md5").update(bytes).digest("base64"));
  assert.equal(captured.input.ContentType, "image/png");
  assert.equal(captured.input.ContentLength, bytes.length);
  assert.deepEqual(captured.input.Body, bytes);
});


test("private award sources use the shared OSS integrity contract and propagate deletion failures", async t => {
  const { saveOfficialAwardSource, deleteOfficialAwardSource } = await import("@/lib/storage/official-awards");
  const env = { ...credentials, S3_PROVIDER: "oss", S3_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com", S3_FORCE_PATH_STYLE: "false", UPLOAD_STORAGE_DRIVER: "s3", S3_OBJECT_PREFIX: "uploads" };
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { process.env = previous; });
  const bytes = Buffer.from("synthetic private source");
  let captured: PutObjectCommand | undefined;
  const send = t.mock.method(S3Client.prototype, "send", async (command: PutObjectCommand) => { captured = command; return {}; });
  const key = await saveOfficialAwardSource("11111111-1111-4111-8111-111111111111", bytes);
  assert.equal(key, "uploads/private/official-awards/11111111-1111-4111-8111-111111111111.source");
  assert.equal(captured?.input.ContentMD5, createHash("md5").update(bytes).digest("base64"));
  assert.equal(captured?.input.ContentLength, bytes.length);
  assert.equal(captured?.input.ContentType, "application/octet-stream");
  assert.equal(captured?.input.CacheControl, "private, no-store");
  send.mock.mockImplementation(async () => { throw new Error("synthetic denied"); });
  await assert.rejects(deleteOfficialAwardSource(key), /synthetic denied/);
  await assert.rejects(saveOfficialAwardSource("11111111-1111-4111-8111-111111111111", bytes), /synthetic denied/);
});
