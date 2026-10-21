import { createHash } from "node:crypto";

// Shared by bounded in-memory uploads, including private award source files.
// Does not choose a bucket, key, visibility or authorization policy.
export function bufferedS3Integrity(bytes: Buffer, provider: string) {
  if (provider !== "s3" && provider !== "oss") throw new Error("Unsupported S3 provider");
  return {
    ContentLength: bytes.byteLength,
    ...(provider === "oss" ? { ContentMD5: createHash("md5").update(bytes).digest("base64") } : {}),
  };
}
