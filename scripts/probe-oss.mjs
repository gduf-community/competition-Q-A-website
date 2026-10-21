import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";

const bucket = "aicompetitions";
const region = "cn-guangzhou";
const endpoint = "https://s3.oss-cn-guangzhou.aliyuncs.com";
const safeCodes = new Set(["PublicEndpointForbidden", "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "NoSuchBucket", "TimeoutError", "AbortError", "ReadMismatch"]);
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function readBounded(body, expectedLength) {
  if (!body || !body[Symbol.asyncIterator]) throw Object.assign(new Error(), { name: "ReadMismatch" });
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const chunks = [];
        let size = 0;
        for await (const chunk of body) {
          size += chunk.length;
          if (size > expectedLength) throw Object.assign(new Error(), { name: "ReadMismatch" });
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => {
        body.destroy?.();
        reject(Object.assign(new Error(), { name: "TimeoutError" }));
      }, 15000); }),
    ]);
  } finally { clearTimeout(timer); body.destroy?.(); }
}

// No dotenv, credential discovery, deletion, service activation or app/database imports.
export async function probeOss({ allowWrite = false, env = process.env, emit = record => console.log(JSON.stringify(record)), createClient = config => new S3Client(config) } = {}) {
  if (!allowWrite) { emit({ status: "not_run", reason: "Explicit --write-and-read-aicompetitions required" }); return false; }
  if (env.S3_PROVIDER !== "oss" || env.S3_BUCKET !== bucket || env.S3_REGION !== region || env.S3_ENDPOINT !== endpoint ||
      ![undefined, "false", "0", "no"].includes(env.S3_FORCE_PATH_STYLE) ||
      !env.S3_ACCESS_KEY_ID?.trim() || !env.S3_SECRET_ACCESS_KEY?.trim() ||
      [env.S3_ACCESS_KEY_ID, env.S3_SECRET_ACCESS_KEY].some(value => value.startsWith("REPLACE_"))) {
    emit({ status: "not_run", reason: "Expected scoped OSS credentials and the confirmed Guangzhou public endpoint" });
    return false;
  }
  const key = `uploads/private/migration-probe/${randomUUID()}.txt`;
  const bytes = Buffer.from(`competition-qa synthetic migration probe ${randomUUID()}\n`);
  const record = { bucket, key, bytes: bytes.length, sha256: sha256(bytes) };
  let client;
  let writeState = "not_attempted";
  try {
    client = createClient({ region, endpoint, forcePathStyle: false, maxAttempts: 1,
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID.trim(), secretAccessKey: env.S3_SECRET_ACCESS_KEY.trim() },
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: { connectionTimeout: 5000, requestTimeout: 15000 },
    });
    // Log the random key before I/O so ambiguous PUT outcomes remain traceable.
    emit({ ...record, status: "planned", retained: true });
    writeState = "uncertain";
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.length,
      ContentType: "text/plain; charset=utf-8", ContentMD5: createHash("md5").update(bytes).digest("base64") }), { abortSignal: AbortSignal.timeout(15000) });
    writeState = "confirmed";
    const response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(15000) });
    const actual = await readBounded(response.Body, bytes.length);
    if (!actual.equals(bytes)) throw Object.assign(new Error(), { name: "ReadMismatch" });
    emit({ ...record, status: "verified", writeState, retained: true });
    return true;
  } catch (error) {
    const code = safeCodes.has(error?.name) ? error.name : "ProbeFailed";
    const httpStatus = Number.isInteger(error?.$metadata?.httpStatusCode) ? error.$metadata.httpStatusCode : undefined;
    // Never emit provider messages, request headers, raw exceptions or environment values.
    emit({ ...record, status: "failed", writeState, code, httpStatus, retained: true });
    return false;
  } finally { client?.destroy(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.length === 1 && args[0] === "--help") {
    console.log("No I/O performed. Use --write-and-read-aicompetitions only for an approved target-host probe with existing scoped S3_* environment credentials. The synthetic object is retained; no deletion or service activation occurs.");
  } else if (args.length !== 1 || args[0] !== "--write-and-read-aicompetitions") {
    console.error("Unsupported arguments; no I/O performed."); process.exitCode = 2;
  } else {
    process.exitCode = await probeOss({ allowWrite: true }) ? 0 : 1;
  }
}
