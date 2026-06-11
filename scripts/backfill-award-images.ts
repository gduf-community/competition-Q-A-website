import { eq } from "drizzle-orm";
import { config as loadEnv } from "dotenv";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { awardCertificates } from "@/lib/db/schema";
import { normalizeUploadStorageKey } from "@/lib/storage/public-url";
import { readUploadedFile } from "@/lib/storage/storage-driver";
import { saveAwardImageVariants } from "@/server/services/award-image-service";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

interface BackfillCounters {
  scanned: number;
  updated: number;
  skipped: number;
  failed: number;
}

function needsBackfill(row: {
  imageUrl: string;
  imageThumbUrl: string | null;
  imageLargeUrl: string | null;
}) {
  return (
    !row.imageThumbUrl ||
    !row.imageLargeUrl ||
    !row.imageUrl.toLowerCase().endsWith(".webp")
  );
}

async function main() {
  if (!isDatabaseConfigured()) {
    throw new Error("数据库未配置，无法执行奖状图片回填。");
  }

  const db = getDb();
  const rows = await db
    .select({
      id: awardCertificates.id,
      competitionId: awardCertificates.competitionId,
      imageUrl: awardCertificates.imageUrl,
      imageThumbUrl: awardCertificates.imageThumbUrl,
      imageLargeUrl: awardCertificates.imageLargeUrl,
    })
    .from(awardCertificates);

  const counters: BackfillCounters = {
    scanned: rows.length,
    updated: 0,
    skipped: 0,
    failed: 0,
  };

  for (const row of rows) {
    if (!needsBackfill(row)) {
      counters.skipped += 1;
      continue;
    }

    try {
      const storageKey = normalizeUploadStorageKey(row.imageUrl);
      if (!storageKey) {
        throw new Error("奖状图片存储键为空。");
      }

      const bytes = await readUploadedFile(storageKey);
      const variants = await saveAwardImageVariants({
        bytes,
        competitionId: row.competitionId,
        fileName: storageKey.split("/").pop() ?? `award-${row.id}.webp`,
      });

      await db
        .update(awardCertificates)
        .set({
          imageUrl: variants.imageUrl,
          imageThumbUrl: variants.imageThumbUrl,
          imageLargeUrl: variants.imageLargeUrl,
          updatedAt: new Date(),
        })
        .where(eq(awardCertificates.id, row.id));

      counters.updated += 1;
    } catch (error) {
      counters.failed += 1;
      console.error("[award-images] backfill failed:", {
        id: row.id,
        imageUrl: row.imageUrl,
        error,
      });
    }
  }

  console.log("[award-images] result", counters);
}

void main().catch((error) => {
  console.error("[award-images] failed:", error);
  process.exitCode = 1;
});
