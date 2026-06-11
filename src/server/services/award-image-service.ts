import { processUploadedImage } from "@/lib/image/process";
import { saveUploadedFile } from "@/lib/storage/storage-driver";

interface SaveAwardImageVariantsInput {
  bytes: Buffer;
  competitionId: string;
  fileName: string;
}

export interface SavedAwardImageVariants {
  imageUrl: string;
  imageThumbUrl: string;
  imageLargeUrl: string;
}

function getBaseName(fileName: string) {
  return fileName.replace(/\.[^.]+$/, "") || "award-certificate";
}

function buildVariantFile(baseName: string, suffix: string, bytes: Buffer) {
  return {
    name: `${baseName}-${suffix}.webp`,
    type: "image/webp",
    lastModified: Date.now(),
    size: bytes.length,
    arrayBuffer: () =>
      Promise.resolve(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ),
      ),
  } as File;
}

export async function saveAwardImageVariants(
  input: SaveAwardImageVariantsInput,
): Promise<SavedAwardImageVariants> {
  const variants = await processUploadedImage(input.bytes);
  const baseName = getBaseName(input.fileName);

  const [thumb, medium, large] = await Promise.all([
    saveUploadedFile({
      file: buildVariantFile(baseName, "thumb", variants.thumb),
      scope: "award",
      competitionId: input.competitionId,
      mimeType: "image/webp",
    }),
    saveUploadedFile({
      file: buildVariantFile(baseName, "medium", variants.medium),
      scope: "award",
      competitionId: input.competitionId,
      mimeType: "image/webp",
    }),
    saveUploadedFile({
      file: buildVariantFile(baseName, "large", variants.large),
      scope: "award",
      competitionId: input.competitionId,
      mimeType: "image/webp",
    }),
  ]);

  return {
    imageUrl: medium.storageKey,
    imageThumbUrl: thumb.storageKey,
    imageLargeUrl: large.storageKey,
  };
}
