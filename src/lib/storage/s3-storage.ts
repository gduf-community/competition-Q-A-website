import { Readable } from "node:stream";
import { readStorageBody } from "@/lib/storage/read-body";
import { randomUUID } from "node:crypto";

import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import {
  parseUploadStorageKey,
  getS3ObjectPrefix,
  resolveUploadVisibilityByScope,
  type UploadStorageScope,
} from "@/lib/storage/storage-key";
import type { SaveUploadedFileInput, UploadedFileMeta } from "@/lib/storage/types";

import { resolveS3Config } from "./s3-config";
import { bufferedS3Integrity } from "./s3-integrity";

import { sanitizeFileName, sanitizeSegment } from "./local-storage";
import { resolveMimeTypeFromBytes } from "./file-security";

let cachedClient: S3Client | null = null;

function isMissingS3Object(error: unknown) {
  const value = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    value?.$metadata?.httpStatusCode === 404 ||
    value?.name === "NoSuchKey" ||
    value?.name === "NotFound"
  );
}

function storageKeyCandidates(key: { storageKey: string; isLegacy: boolean }) {
  const candidates = [key.storageKey];
  // Older S3 deployments may have stored the DB legacy key without the
  // `uploads/` namespace. Keep that path as a read-only fallback.
  if (key.isLegacy && key.storageKey.startsWith("uploads/competition/")) {
    candidates.push(key.storageKey.slice("uploads/".length));
  }
  return [...new Set(candidates)];
}

async function getS3Object(
  client: S3Client,
  bucket: string,
  keys: string[],
  signal?: AbortSignal,
) {
  let lastError: unknown;
  for (const key of keys) {
    try {
      return await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: signal },
      );
    } catch (error) {
      if (!isMissingS3Object(error)) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error("S3 object not found.");
}

async function headS3Object(
  client: S3Client,
  bucket: string,
  keys: string[],
  signal?: AbortSignal,
) {
  let lastError: unknown;
  for (const key of keys) {
    try {
      return await client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: signal },
      );
    } catch (error) {
      if (!isMissingS3Object(error)) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error("S3 object not found.");
}

export function getS3Config() {
  return { ...resolveS3Config(), objectPrefix: getS3ObjectPrefix() };
}

export function getS3Client() {
  if (cachedClient) {
    return cachedClient;
  }

  const config = getS3Config();
  cachedClient = new S3Client(config.clientConfig);

  return cachedClient;
}

export async function readS3File(storageKey: string, signal?: AbortSignal): Promise<Buffer> {
  return (await readS3FileWithMetadata(storageKey, signal)).file;
}

export async function readS3FileWithMetadata(storageKey: string, signal?: AbortSignal, maxBytes?: number) {
  signal?.throwIfAborted();
  const parsedStorageKey = parseUploadStorageKey(storageKey);
  if (!parsedStorageKey) {
    throw new Error("Invalid S3 storage key.");
  }

  const config = getS3Config();
  const client = getS3Client();
  const response = await getS3Object(
    client,
    config.bucket,
    storageKeyCandidates(parsedStorageKey),
    signal,
  );
  if (!(response.Body instanceof Readable)) throw new Error("S3 object body is unavailable.");
  if (response.ContentLength !== undefined && (!Number.isSafeInteger(response.ContentLength) || response.ContentLength < 0 ||
      maxBytes !== undefined && response.ContentLength > maxBytes)) {
    response.Body.destroy();
    throw new Error("Stored file exceeds read limit or has invalid length.");
  }
  const file = await readStorageBody(response.Body, signal, maxBytes);
  if (response.ContentLength !== undefined && file.length !== response.ContentLength) throw new Error("Stored file length changed during read.");
  return { file, metadata: {
    sizeBytes: file.length,
    mimeType: response.ContentType ?? resolveMimeTypeFromBytes(parsedStorageKey.fileName, file),
    etag: response.ETag ? `${response.VersionId ?? ""}:${response.ETag}` : "",
    lastModified: response.LastModified ?? new Date(0),
  } };
}

export async function headS3File(storageKey: string, signal?: AbortSignal) {
  const key = parseUploadStorageKey(storageKey);
  if (!key) throw new Error("Invalid S3 storage key.");
  const metadata = await headS3Object(
    getS3Client(),
    getS3Config().bucket,
    storageKeyCandidates(key),
    signal,
  );
  if (!Number.isSafeInteger(metadata.ContentLength) || metadata.ContentLength! < 0 || !metadata.ETag || !metadata.LastModified) {
    throw new Error("Stored file metadata unavailable.");
  }
  return { sizeBytes: metadata.ContentLength!, mimeType: metadata.ContentType ?? resolveMimeTypeFromBytes(key.fileName, new Uint8Array()),
    etag: `${metadata.VersionId ?? ""}:${metadata.ETag}`, lastModified: metadata.LastModified };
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
      ...bufferedS3Integrity(bytes, config.provider),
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
