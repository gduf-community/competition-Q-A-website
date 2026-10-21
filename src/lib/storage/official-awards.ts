import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { DeleteObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { getS3Client, getS3Config } from "./s3-storage";
import { bufferedS3Integrity } from "./s3-integrity";
import { getS3ObjectPrefix } from "./storage-key";

// Deliberately outside the generic uploads namespace/parser: no public URL or generic read route.
const prefix = () => `${getS3ObjectPrefix()}/private/official-awards/`;
const localRoot = () => path.resolve(process.env.UPLOAD_LOCAL_DIR?.trim() || path.join(os.tmpdir(), "competition-qa-platform", "uploads"), ".official-awards");
function localPath(key: string) {
  if (!key.startsWith(prefix()) || !/^[0-9a-f-]{36}\.source$/.test(key.slice(prefix().length))) throw new Error("Invalid private source key");
  return path.join(localRoot(), key.slice(prefix().length));
}
function s3() {
  const driver = process.env.UPLOAD_STORAGE_DRIVER ?? "local";
  if (!["s3", "local"].includes(driver)) throw new Error("Unsupported private storage driver");
  return driver === "s3";
}
export async function saveOfficialAwardSource(id: string, bytes: Buffer) {
  const key = `${prefix()}${id}.source`;
  if (s3()) {
    const config = getS3Config();
    await getS3Client().send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: bytes, ...bufferedS3Integrity(bytes, config.provider), ContentType: "application/octet-stream", CacheControl: "private, no-store" }));
  } else {
    await mkdir(localRoot(), { recursive: true, mode: 0o700 });
    await writeFile(localPath(key), bytes, { flag: "wx", mode: 0o600 });
  }
  return key;
}
export async function deleteOfficialAwardSource(key: string) {
  localPath(key); // validate even for S3
  if (s3()) await getS3Client().send(new DeleteObjectCommand({ Bucket: getS3Config().bucket, Key: key }));
  else await unlink(localPath(key)).catch(e => { if (e.code !== "ENOENT") throw e; });
}
export async function listOldOfficialAwardSources(before: Date) {
  const result: string[] = [];
  if (s3()) {
    let token: string | undefined;
    do {
      const page = await getS3Client().send(new ListObjectsV2Command({ Bucket: getS3Config().bucket, Prefix: prefix(), ContinuationToken: token, MaxKeys: 1000 }));
      for (const item of page.Contents ?? []) if (item.Key && item.LastModified && item.LastModified < before) { localPath(item.Key); result.push(item.Key); }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  } else {
    for (const file of await readdir(localRoot()).catch(e => { if (e.code === "ENOENT") return [] as string[]; throw e; })) {
      const key = prefix() + file;
      if ((await stat(localPath(key))).mtime < before) result.push(key);
    }
  }
  return result;
}
