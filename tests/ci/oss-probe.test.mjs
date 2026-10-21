import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { probeOss } from "../../scripts/probe-oss.mjs";

const env = { S3_PROVIDER: "oss", S3_BUCKET: "aicompetitions", S3_REGION: "cn-guangzhou", S3_ENDPOINT: "https://s3.oss-cn-guangzhou.aliyuncs.com", S3_ACCESS_KEY_ID: "synthetic-key", S3_SECRET_ACCESS_KEY: "synthetic-secret" };
test("probe performs no I/O without explicit opt-in or with other buckets/CNAME/internal/placeholder credentials", async () => {
  const createClient = () => { throw new Error("Unexpected client creation"); };
  assert.equal(await probeOss({ env, createClient, emit() {} }), false);
  for (const patch of [{ S3_BUCKET: "gduf-mlflow" }, { S3_ENDPOINT: "https://custom.example.com" }, { S3_ENDPOINT: "https://s3.oss-cn-guangzhou-internal.aliyuncs.com" }, { S3_SECRET_ACCESS_KEY: "REPLACE_SECRET" }]) {
    assert.equal(await probeOss({ allowWrite: true, env: { ...env, ...patch }, createClient, emit() {} }), false);
  }
});
test("probe writes only a new isolated synthetic key, reads exact bytes, disables retries and never deletes", async () => {
  const records = [], commands = [];
  let written, destroyed = false;
  const result = await probeOss({ allowWrite: true, env, emit: record => records.push(record), createClient(config) {
    assert.equal(config.maxAttempts, 1);
    assert.equal(config.forcePathStyle, false);
    return { async send(command, options) {
      assert.ok(options.abortSignal);
      commands.push(command);
      if (command instanceof PutObjectCommand) { written = command.input.Body; return {}; }
      assert.ok(command instanceof GetObjectCommand);
      return { Body: Readable.from([written]) };
    }, destroy() { destroyed = true; } };
  } });
  assert.equal(result, true);
  assert.equal(commands.length, 2);
  assert.equal(commands[0].input.Key, commands[1].input.Key);
  assert.match(commands[0].input.Key, /^uploads\/private\/migration-probe\/[a-f0-9-]{36}\.txt$/);
  assert.ok(written.length < 128);
  assert.equal(records[0].status, "planned");
  assert.equal(records.at(-1).status, "verified");
  assert.equal(records.at(-1).retained, true);
  assert.equal(destroyed, true);
});
test("probe reports ambiguous PUT outcome with a retained key and redacts provider errors", async () => {
  const records = [];
  let calls = 0;
  assert.equal(await probeOss({ allowWrite: true, env, emit: record => records.push(record), createClient: () => ({ async send() {
    calls++; throw Object.assign(new Error("synthetic-secret Authorization complete-connection-string"), { name: "PublicEndpointForbidden", $metadata: { httpStatusCode: 400 } });
  }, destroy() {} }) }), false);
  assert.equal(calls, 1);
  assert.equal(records.at(-1).writeState, "uncertain");
  assert.equal(records.at(-1).code, "PublicEndpointForbidden");
  assert.equal(records.at(-1).httpStatus, 400);
  assert.doesNotMatch(JSON.stringify(records), /synthetic-secret|Authorization|connection-string/);
});
test("probe fails if readback differs or exceeds the synthetic object size", async () => {
  for (const bytes of [Buffer.from("wrong"), Buffer.alloc(1000)]) {
    const records = [];
    assert.equal(await probeOss({ allowWrite: true, env, emit: record => records.push(record), createClient: () => ({ async send(command) {
      return command instanceof PutObjectCommand ? {} : { Body: Readable.from([bytes]) };
    }, destroy() {} }) }), false);
    assert.equal(records.at(-1).writeState, "confirmed");
    assert.equal(records.at(-1).code, "ReadMismatch");
  }
});
