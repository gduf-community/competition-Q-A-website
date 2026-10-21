import type { S3ClientConfig } from "@aws-sdk/client-s3";

// Explicit opt-in: existing S3/MinIO installations keep their previous defaults.
export function resolveS3Config(env: Record<string, string | undefined> = process.env) {
  const provider = env.S3_PROVIDER?.trim() || "s3";
  if (provider !== "s3" && provider !== "oss") throw new Error("S3_PROVIDER must be s3 or oss.");
  const bucket = env.S3_BUCKET?.trim();
  const region = env.S3_REGION?.trim();
  const accessKeyId = env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.S3_SECRET_ACCESS_KEY?.trim();
  const endpoint = env.S3_ENDPOINT?.trim();
  if (!bucket || !region || !accessKeyId || !secretAccessKey) {
    throw new Error("S3 storage requires S3_BUCKET/S3_REGION/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY.");
  }
  const pathStyle = env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  const forcePathStyle = pathStyle === undefined ? provider === "s3" : ["1", "true", "yes"].includes(pathStyle);
  if (provider === "oss") {
    // Scope this profile to standard regional S3-compatible OSS endpoints, not CNAMEs or bucket URLs.
    if (!/^[a-z][a-z0-9-]+$/.test(region) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
      throw new Error("OSS requires a regional ID and a DNS-compatible bucket name.");
    }
    let url: URL;
    try { url = new URL(endpoint || ""); } catch { throw new Error("OSS requires an explicit HTTPS S3-compatible endpoint."); }
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash ||
        ![`s3.oss-${region}.aliyuncs.com`, `s3.oss-${region}-internal.aliyuncs.com`].includes(url.hostname)) {
      throw new Error("OSS endpoint must match S3_REGION and use the regional S3-compatible HTTPS endpoint.");
    }
    if (forcePathStyle || pathStyle !== undefined && !["0", "false", "no"].includes(pathStyle)) {
      throw new Error("OSS only supports virtual-host addressing; S3_FORCE_PATH_STYLE must be false or unset.");
    }
  }
  const clientConfig: S3ClientConfig = {
    region, endpoint: endpoint || undefined, forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
    // Avoid optional AWS-specific CRC negotiation on the OSS compatibility API.
    // PUT integrity is retained using Content-MD5; all OSS traffic requires HTTPS.
    ...(provider === "oss" ? { requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" } as const : {}),
  };
  return { provider, bucket, clientConfig };
}
