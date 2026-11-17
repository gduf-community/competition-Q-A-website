import { processUploadedImage } from "@/lib/image/process";
import { saveUploadedFile } from "@/lib/storage/storage-driver";
import { deleteUploadedFile } from "@/lib/storage/upload-deletion";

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

  const saved = await Promise.allSettled([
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
  const failure = saved.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure) {
    // A partial variant write is unreachable: remove whichever siblings already landed.
    const written = saved.flatMap(result => result.status === "fulfilled" ? [result.value.storageKey] : []);
    await Promise.allSettled(written.map(key => deleteUploadedFile(key)));
    throw failure.reason;
  }
  const [thumb, medium, large] = saved.map(result => (result as PromiseFulfilledResult<{ storageKey: string }>).value);

  return {
    imageUrl: medium.storageKey,
    imageThumbUrl: thumb.storageKey,
    imageLargeUrl: large.storageKey,
  };
}

/**
 * Best-effort compensation after the award row fails to commit. Cleanup errors
 * must not replace the original write failure.
 */
export async function deleteAwardImageVariants(variants: SavedAwardImageVariants) {
  const keys = new Set([variants.imageUrl, variants.imageThumbUrl, variants.imageLargeUrl]);
  await Promise.allSettled([...keys].map(key => deleteUploadedFile(key)));
}
