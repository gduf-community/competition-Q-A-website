import { rm } from "node:fs/promises";

import { DeleteObjectCommand } from "@aws-sdk/client-s3";

import { resolveLocalFilePath } from "@/lib/storage/local-storage";
import { getS3Client, getS3Config } from "@/lib/storage/s3-storage";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";

/**
 * Best-effort deletion for an upload object that was written but never became
 * reachable. Kept outside the shared read/save driver so compensation can be
 * added without widening the dependency closure of unrelated upload routes.
 */
export async function deleteUploadedFile(storageKey: string): Promise<void> {
  const driver = (process.env.UPLOAD_STORAGE_DRIVER ?? "local").trim().toLowerCase();
  if (driver === "s3") {
    const parsedStorageKey = parseUploadStorageKey(storageKey);
    if (!parsedStorageKey) {
      throw new Error("Invalid S3 storage key.");
    }
    const config = getS3Config();
    await getS3Client().send(new DeleteObjectCommand({
      Bucket: config.bucket,
      Key: parsedStorageKey.storageKey,
    }));
    return;
  }
  if (driver !== "local") {
    throw new Error(`Unsupported UPLOAD_STORAGE_DRIVER: ${driver}`);
  }
  await rm(resolveLocalFilePath(storageKey), { force: true });
}
