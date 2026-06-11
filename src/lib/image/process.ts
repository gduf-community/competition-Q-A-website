import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";

import { ALLOWED_IMAGE_MIME, COMPRESSION_SIZES } from "./config";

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
    processSize(input, COMPRESSION_SIZES.thumb, { fit: "cover", quality: 72 }),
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
