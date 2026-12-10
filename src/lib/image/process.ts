import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

import { HALL_OF_FAME_PHOTO_ALLOWED_TYPES } from "@/lib/constants/hall-of-fame";

import { ALLOWED_IMAGE_MIME, COMPRESSION_SIZES } from "./config";

const hallPortraitMimeTypes = new Set<string>(HALL_OF_FAME_PHOTO_ALLOWED_TYPES);

export interface ProcessedImageResult {
  thumb: Buffer;
  medium: Buffer;
  large: Buffer;
  metadata: {
    originalWidth: number;
    originalHeight: number;
    originalFormat: string | undefined;
    thumbSize: number;
    mediumSize: number;
    largeSize: number;
  };
}

export async function processUploadedImage(
  input: Buffer,
): Promise<ProcessedImageResult> {
  const type = await fileTypeFromBuffer(input);
  if (!type || !ALLOWED_IMAGE_MIME.has(type.mime)) {
    throw new Error("不支持的图片格式");
  }

  const image = sharp(input, {
    limitInputPixels: 24_000_000,
    failOn: "error",
  }).rotate();

  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error("无法读取图片尺寸");
  }

  if (metadata.width * metadata.height > 24_000_000) {
    throw new Error("图片分辨率过高");
  }

  const [thumb, medium, large] = await Promise.all([
    processSize(input, COMPRESSION_SIZES.thumb, { fit: "inside", quality: 72 }),
    processSize(input, COMPRESSION_SIZES.medium, {
      fit: "inside",
      quality: 78,
    }),
    processSize(input, COMPRESSION_SIZES.large, { fit: "inside", quality: 82 }),
  ]);

  return {
    thumb,
    medium,
    large,
    metadata: {
      originalWidth: metadata.width,
      originalHeight: metadata.height,
      originalFormat: metadata.format,
      thumbSize: thumb.byteLength,
      mediumSize: medium.byteLength,
      largeSize: large.byteLength,
    },
  };
}

async function processSize(
  input: Buffer,
  size: number,
  opts: { fit: "inside" | "cover"; quality: number },
): Promise<Buffer> {
  return sharp(input, {
    limitInputPixels: 24_000_000,
    failOn: "error",
  })
    .rotate()
    .resize({
      width: size,
      height: size,
      fit: opts.fit,
      withoutEnlargement: true,
    })
    .webp({ quality: opts.quality })
    .toBuffer();
}

export async function processHallPortrait(input: Buffer) {
  const type = await fileTypeFromBuffer(input);
  if (!type || !hallPortraitMimeTypes.has(type.mime)) {
    throw new Error("不支持的图片格式");
  }
  const image = sharp(input, { limitInputPixels: 12_000_000, failOn: "warning" });
  const metadata = await image.metadata();
  if ((metadata.pages ?? 1) !== 1) throw new Error("仅支持单帧照片");

  // Decode sequentially to bound working memory. Re-encoding drops EXIF and other metadata.
  const photo = await image.clone().autoOrient().resize({
    width: 960, height: 960, fit: "inside", withoutEnlargement: true,
  }).webp({ quality: 82 }).toBuffer();
  const thumb = await image.autoOrient().resize({
    width: 320, height: 320, fit: "inside", withoutEnlargement: true,
  }).webp({ quality: 76 }).toBuffer();
  return { photo, thumb };
}
