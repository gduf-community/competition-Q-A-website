import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import sharp from "sharp";

import { processUploadedImage } from "@/lib/image/process";
import { saveUploadedFile } from "@/lib/storage/storage-driver";
import { resolveLocalFilePath } from "@/lib/storage/local-storage";
import { deleteUploadedFile } from "@/lib/storage/upload-deletion";

function certificate(width: number, height: number) {
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><rect width="20%" height="100%" fill="#e02020"/><rect x="80%" width="20%" height="100%" fill="#20c020"/><rect width="100%" height="20%" fill="#2040e0"/><rect y="80%" width="100%" height="20%" fill="#e0c020"/></svg>`)).png().toBuffer();
}

for (const [width, height] of [[1600, 900], [900, 1600], [3200, 160], [160, 3200], [80, 40]]) {
  test(`award variants preserve all four edges at ${width}x${height}`, async () => {
    const result = await processUploadedImage(await certificate(width, height));
    for (const [key, limit] of [["thumb", 320], ["medium", 960], ["large", 1920]] as const) {
      const bytes = result[key];
      const metadata = await sharp(bytes).metadata();
      const scale = Math.min(1, limit / Math.max(width, height));
      assert.deepEqual([metadata.format, metadata.width, metadata.height], ["webp", width * scale, height * scale]);
      const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => {
        const offset = (Math.min(info.height - 1, Math.floor(info.height * y)) * info.width + Math.min(info.width - 1, Math.floor(info.width * x))) * info.channels;
        return [...data.subarray(offset, offset + 3)];
      };
      const [left, right, top, bottom] = [pixel(0.03, 0.5), pixel(0.97, 0.5), pixel(0.5, 0.03), pixel(0.5, 0.97)];
      assert.ok(left[0] > left[1] + 60 && left[0] > left[2] + 60, "left red border survives");
      assert.ok(right[1] > right[0] + 60 && right[1] > right[2] + 60, "right green border survives");
      assert.ok(top[2] > top[0] + 60 && top[2] > top[1] + 60, "top blue border survives");
      assert.ok(bottom[0] > bottom[2] + 60 && bottom[1] > bottom[2] + 60, "bottom yellow border survives");
    }
  });
}

test("award processing keeps orientation, format rejection and corrupt-file rejection", async () => {
  const input = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#123456" } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const result = await processUploadedImage(input);
  const thumb = await sharp(result.thumb).metadata();
  assert.deepEqual([thumb.width, thumb.height, thumb.orientation], [160, 320, undefined]);
  const gif = await sharp(await certificate(80, 40)).gif().toBuffer();
  await assert.rejects(processUploadedImage(gif), /不支持的图片格式/);
  await assert.rejects(processUploadedImage(Buffer.from("synthetic corrupt file")), /不支持的图片格式/);
  await assert.rejects(processUploadedImage((await certificate(800, 400)).subarray(0, 100)));
});

test("award variant writes clean up landed siblings after a partial storage failure and can retry", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "award-image-179-"));
  const previous = { driver: process.env.UPLOAD_STORAGE_DRIVER, directory: process.env.UPLOAD_LOCAL_DIR };
  process.env.UPLOAD_STORAGE_DRIVER = "local";
  process.env.UPLOAD_LOCAL_DIR = root;
  context.after(async () => {
    if (previous.driver === undefined) delete process.env.UPLOAD_STORAGE_DRIVER; else process.env.UPLOAD_STORAGE_DRIVER = previous.driver;
    if (previous.directory === undefined) delete process.env.UPLOAD_LOCAL_DIR; else process.env.UPLOAD_LOCAL_DIR = previous.directory;
    await rm(root, { recursive: true, force: true });
  });
  const require = createRequire(import.meta.url);
  let failMedium = true;
  const written: string[] = [];
  const mocks: Record<string, unknown> = {
    "@/lib/image/process": { processUploadedImage },
    "@/lib/storage/storage-driver": { saveUploadedFile: async (input: Parameters<typeof saveUploadedFile>[0]) => {
      if (failMedium && input.file.name.endsWith("-medium.webp")) throw Error("synthetic storage failure");
      const saved = await saveUploadedFile(input); written.push(saved.storageKey); return saved;
    } },
    "@/lib/storage/upload-deletion": { deleteUploadedFile },
  };
  const code = ts.transpileModule(await readFile("src/server/services/award-image-service.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const compiledModule = { exports: {} as { saveAwardImageVariants: (input: { bytes: Buffer; fileName: string; competitionId: string }) => Promise<{ imageUrl: string; imageThumbUrl: string; imageLargeUrl: string }> } };
  new Function("require", "module", "exports", code)((name: string) => mocks[name] ?? require(name), compiledModule, compiledModule.exports);
  const input = { bytes: await certificate(900, 1600), fileName: "synthetic-certificate.png", competitionId: randomUUID() };
  await assert.rejects(compiledModule.exports.saveAwardImageVariants(input), /synthetic storage failure/);
  assert.equal(written.length, 2);
  for (const key of written) await assert.rejects(access(resolveLocalFilePath(key)));
  failMedium = false;
  const saved = await compiledModule.exports.saveAwardImageVariants(input);
  assert.equal(new Set(Object.values(saved)).size, 3);
  for (const [key, max] of [[saved.imageThumbUrl, 320], [saved.imageUrl, 960], [saved.imageLargeUrl, 1920]] as const) {
    const metadata = await sharp(await readFile(resolveLocalFilePath(key))).metadata();
    assert.ok(metadata.height! <= max && metadata.height! > metadata.width!);
    await deleteUploadedFile(key);
    await assert.rejects(access(resolveLocalFilePath(key)));
  }
});
