import { createHash, randomUUID } from "node:crypto";

import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import {
  parseUploadStorageKey,
  getS3ObjectPrefix,
  resolveUploadVisibilityByScope,
  type UploadStorageScope,
} from "@/lib/storage/storage-key";
import type { SaveUploadedFileInput, UploadedFileMeta } from "@/lib/storage/types";

import { resolveS3Config } from "./s3-config";

import { sanitizeFileName, sanitizeSegment } from "./local-storage";

let cachedClient: S3Client | null = null;

function getS3Config() {
  return { ...resolveS3Config(), objectPrefix: getS3ObjectPrefix() };
}

function getS3Client() {
  if (cachedClient) {
    return cachedClient;
  }

  const config = getS3Config();
  cachedClient = new S3Client(config.clientConfig);

  return cachedClient;
}

export async function readS3File(storageKey: string, signal?: AbortSignal): Promise<Buffer> {
  const parsedStorageKey = parseUploadStorageKey(storageKey);
  if (!parsedStorageKey) {
    throw new Error("Invalid S3 storage key.");
  }

  const config = getS3Config();
  const client = getS3Client();
  const response = await client.send(
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: parsedStorageKey.storageKey,
    }),
    { abortSignal: signal },
  );
  if (!response.Body) {
    throw new Error("S3 object body is empty.");
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function saveS3File(
  input: SaveUploadedFileInput,
): Promise<UploadedFileMeta> {
  const config = getS3Config();
  const client = getS3Client();
  const visibility = resolveUploadVisibilityByScope(
    input.scope as UploadStorageScope,
  );
  const scopeDir = sanitizeSegment(input.scope);
  const bucketDir = input.competitionId
    ? sanitizeSegment(input.competitionId)
    : "common";
  const originalName = sanitizeFileName(input.file.name);
  const storedName = `${Date.now()}-${randomUUID()}-${originalName}`;
  const storageKey = `${config.objectPrefix}/${visibility}/${scopeDir}/${bucketDir}/${storedName}`;
  input.signal?.throwIfAborted();
  const bytes = Buffer.from(await input.file.arrayBuffer());

  await client.send(
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: storageKey,
      Body: bytes,
      ContentType: input.mimeType || input.file.type || "application/octet-stream",
      ContentLength: bytes.byteLength,
      ...(config.provider === "oss" ? { ContentMD5: createHash("md5").update(bytes).digest("base64") } : {}),
    }),
    { abortSignal: input.signal },
  );

  return {
    originalName,
    storedName,
    storageKey,
    publicUrl: buildUploadPublicUrlFromKey(storageKey),
    sizeBytes: bytes.byteLength,
    mimeType: input.mimeType || input.file.type || "application/octet-stream",
  };
}
