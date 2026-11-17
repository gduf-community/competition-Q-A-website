import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";

import { processHallPortrait, processUploadedImage } from "@/lib/image/process";
import { resolveLocalFilePath } from "@/lib/storage/local-storage";
import { HallPortraitError, uploadHallPortrait, verifyHallPortrait } from "@/server/services/hall-of-fame-portrait-service";

function fixtureImage() {
  return sharp({ create: { width: 640, height: 480, channels: 3, background: "#254466" } });
}

test("hall portraits decode JPEG, PNG and WebP but reject AVIF", async () => {
  for (const format of ["jpeg", "png", "webp"] as const) {
    const { photo, thumb } = await processHallPortrait(await fixtureImage().toFormat(format).toBuffer());
    const photoMetadata = await sharp(photo).metadata();
    const thumbMetadata = await sharp(thumb).metadata();
    assert.deepEqual([photoMetadata.format, photoMetadata.width], ["webp", 640]);
    assert.deepEqual([thumbMetadata.format, thumbMetadata.width], ["webp", 320]);
  }

  const avif = await fixtureImage().avif().toBuffer();
  await assert.rejects(processHallPortrait(avif), /不支持的图片格式/);
  await assert.doesNotReject(processUploadedImage(avif));
});

test("hall portrait binding rejects missing, mismatched and lost thumbnails", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "hall-portrait-test-"));
  const previousDriver = process.env.UPLOAD_STORAGE_DRIVER;
  const previousDirectory = process.env.UPLOAD_LOCAL_DIR;
  process.env.UPLOAD_STORAGE_DRIVER = "local";
  process.env.UPLOAD_LOCAL_DIR = root;
  context.after(async () => {
    if (previousDriver === undefined) delete process.env.UPLOAD_STORAGE_DRIVER;
    else process.env.UPLOAD_STORAGE_DRIVER = previousDriver;
    if (previousDirectory === undefined) delete process.env.UPLOAD_LOCAL_DIR;
    else process.env.UPLOAD_LOCAL_DIR = previousDirectory;
    await rm(root, { recursive: true, force: true });
  });

  const owner = randomUUID();
  const input = await fixtureImage().png().toBuffer();
  const file = new File([new Uint8Array(input)], "fixture.png", { type: "image/png" });
  const first = await uploadHallPortrait(file, owner, AbortSignal.timeout(5_000));
  const second = await uploadHallPortrait(file, owner, AbortSignal.timeout(5_000));
  assert.ok(first.photoThumbKey);
  assert.ok(second.photoThumbKey);
  await verifyHallPortrait(first, owner);

  const invalidPair = (error: unknown): error is HallPortraitError => error instanceof HallPortraitError && error.status === 400;
  await assert.rejects(verifyHallPortrait({ photoKey: first.photoKey }, owner), invalidPair);
  await assert.rejects(verifyHallPortrait({ ...first, photoThumbKey: null }, owner), invalidPair);
  await assert.rejects(verifyHallPortrait({ ...first, photoThumbKey: second.photoThumbKey }, owner), invalidPair);
  await assert.rejects(verifyHallPortrait(first, randomUUID()), invalidPair);

  await unlink(resolveLocalFilePath(first.photoThumbKey));
  await assert.rejects(verifyHallPortrait(first, owner), (error: unknown) =>
    invalidPair(error) && error.message === "照片已不可用，请重新上传。");
});
