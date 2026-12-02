import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";

import type { HallPortraitUploadFile } from "@/lib/contracts/hall-of-fame";
import { getDb } from "@/lib/db/client";
import { hallOfFameAuditLogs, hallOfFameEntries, hallOfFamePhotoRequests } from "@/lib/db/schema";
import { processHallPortrait } from "@/lib/image/process";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import { readUploadedFile, saveUploadedFile } from "@/lib/storage/storage-driver";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import type { UploadFile } from "@/lib/storage/types";
import { assertUploadAllowedForScope } from "@/lib/storage/upload-policy";

export class HallPortraitError extends Error {
  constructor(readonly status: 400 | 403 | 413 | 503, message: string) {
    super(message);
  }
}

const photoName = /-([a-f0-9]{32})-(photo|thumb)\.webp$/;

function portraitPairId(key: string, owner: string, size: "photo" | "thumb") {
  const parsed = parseUploadStorageKey(key);
  if (parsed?.scope !== "hall_portrait" || parsed.bucket !== `user-${owner}` || parsed.storageKey !== key) {
    return null;
  }
  const match = photoName.exec(parsed.fileName);
  return match?.[2] === size ? match[1] : null;
}

export async function verifyHallPortrait(reference: Pick<HallPortraitUploadFile, "photoKey" | "photoThumbKey">, owner: string) {
  const { photoKey, photoThumbKey } = reference;
  const pair = portraitPairId(photoKey, owner, "photo");
  // 每次上传都会生成两种尺寸，绑定时必须校验这对文件都可用。
  if (!pair || !photoThumbKey || pair !== portraitPairId(photoThumbKey, owner, "thumb")) {
    throw new HallPortraitError(400, "照片与缩略图无法配对，请重新上传。");
  }
  const signal = AbortSignal.timeout(5_000);
  for (const [key, limit] of [[photoKey, 960], [photoThumbKey, 320]] as const) {
    let bytes: Buffer;
    try {
      bytes = await readUploadedFile(key, signal);
    } catch (error) {
      const failure = error as { code?: string; name?: string };
      if (failure.code === "ENOENT" || failure.name === "NoSuchKey" || failure.name === "NotFound") {
        throw new HallPortraitError(400, "照片已不可用，请重新上传。");
      }
      throw new HallPortraitError(503, "图片存储暂不可用，请稍后重试。");
    }
    try {
      if (bytes.byteLength > 2 * 1024 * 1024) throw new Error("Stored portrait exceeds limit");
      const image = sharp(bytes, { limitInputPixels: limit * limit, failOn: "warning" });
      const metadata = await image.metadata();
      if (metadata.format !== "webp" || !metadata.width || !metadata.height ||
          metadata.width > limit || metadata.height > limit || (metadata.pages ?? 1) !== 1) {
        throw new Error("Invalid stored portrait");
      }
      await image.stats();
    } catch {
      throw new HallPortraitError(400, "照片格式无效，请重新上传。");
    }
  }
}

export async function uploadHallPortrait(file: UploadFile, owner: string, signal: AbortSignal): Promise<HallPortraitUploadFile> {
  assertUploadAllowedForScope("hall_portrait", file.name, file.size);
  const input = Buffer.from(await file.arrayBuffer());
  const images = await processHallPortrait(input).catch(() => {
    throw new HallPortraitError(400, "请上传可解码的 JPEG、PNG 或 WebP 照片，像素数不得超过 1200 万。");
  });
  const pair = randomUUID().replace(/-/g, "");
  const keys = [];
  for (const kind of ["photo", "thumb"] as const) {
    const bytes = images[kind];
    const stored = await saveUploadedFile({
      file: new File([new Uint8Array(bytes)], `${pair}-${kind}.webp`, { type: "image/webp" }),
      scope: "hall_portrait",
      competitionId: `user-${owner}`,
      mimeType: "image/webp",
      signal,
    });
    // 先确认文件服务能够读回新对象，再把存储引用交给填报流程。
    if (!(await readUploadedFile(stored.storageKey, signal)).equals(bytes)) {
      throw new HallPortraitError(503, "照片保存失败，请重试。");
    }
    keys.push(stored.storageKey);
  }
  const [photoKey, photoThumbKey] = keys;
  return { photoKey, photoThumbKey, previewUrl: buildUploadPublicUrlFromKey(photoThumbKey) };
}

/**
 * 所有名人堂照片上传都进入同一个“照片申请”队列：首次照片和换照共用。
 * 已有 pending 申请时用最新上传替换，保证管理员看到的始终是最后一张图。
 * 与文件存储分离，便于单测只验证图片处理/存储链路。
 */
export async function enqueueHallPortraitPhotoRequest(
  owner: string,
  reference: Pick<HallPortraitUploadFile, "photoKey" | "photoThumbKey">,
) {
  const db = getDb();
  const entry = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.userId, owner),
  });
  if (!entry) throw new HallPortraitError(403, "仅受邀或正式成员可上传照片。");
  if (entry.status === "hidden") throw new HallPortraitError(403, "该条目已隐藏，不能上传照片。");
  await db.transaction(async (tx) => {
    const [pending] = await tx.select().from(hallOfFamePhotoRequests)
      .where(and(
        eq(hallOfFamePhotoRequests.entryId, entry.id),
        eq(hallOfFamePhotoRequests.status, "pending"),
      )).for("update");
    if (pending) {
      await tx.update(hallOfFamePhotoRequests).set({
        photoKey: reference.photoKey,
        photoThumbKey: reference.photoThumbKey,
        expectedRevision: entry.revision,
        requestKind: entry.status === "active" ? "rephoto" : "initial",
        createdAt: new Date(),
      }).where(eq(hallOfFamePhotoRequests.id, pending.id));
      await tx.insert(hallOfFameAuditLogs).values({
        entryId: entry.id, entryUserId: owner, actorId: owner, photoRequestId: pending.id,
        action: "photo_request", after: { status: "pending", revision: entry.revision },
      });
      return;
    }
    const [row] = await tx.insert(hallOfFamePhotoRequests).values({
      entryId: entry.id,
      applicantId: owner,
      photoKey: reference.photoKey,
      photoThumbKey: reference.photoThumbKey,
      status: "pending",
      requestKind: entry.status === "active" ? "rephoto" : "initial",
      expectedRevision: entry.revision,
    }).returning({ id: hallOfFamePhotoRequests.id });
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: owner, actorId: owner, photoRequestId: row.id,
      action: "photo_request", after: { status: "pending", revision: entry.revision },
    });
  });
}

export async function canReviewHallPhotoKey(key: string, ownerBucket: string) {
  const { rows } = await getDb().execute<{ allowed: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM hall_of_fame_entry h JOIN "user" u ON u.id = h.user_id
      WHERE 'user-' || h.user_id = ${ownerBucket} AND u.status = 'active' AND (
        (h.status = 'candidate' AND ${key} IN (h.pending_portrait_key, h.pending_portrait_thumb_key))
        OR EXISTS (
          SELECT 1 FROM hall_of_fame_photo_request r
          WHERE r.entry_id = h.id AND r.applicant_id = h.user_id AND r.status = 'pending'
            AND ${key} IN (r.photo_key, r.photo_thumb_key)
        )
      )
    ) AS allowed
  `);
  return rows[0]?.allowed === true;
}
