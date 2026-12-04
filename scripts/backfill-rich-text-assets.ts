import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { indexRichTextAssets, resolveRichTextContent, type RichTextEntityType } from "@/lib/storage/rich-text";

// No dotenv loading or implicit writes. Supply the intended DATABASE_URL explicitly.
const args = process.argv.slice(2);
if (args.some(arg => arg !== "--apply")) throw new Error("Usage: assets:backfill [--apply]");
if (!process.env.DATABASE_URL) throw new Error("Explicit DATABASE_URL is required.");
const apply = args.includes("--apply");
async function main() {
  let cursor = "", inspected = 0, failed = 0;
  while (true) {
    const rows = (await getDb().execute<{ id: string; entity: RichTextEntityType; key: string; fallback: string }>(sql`
      WITH content AS (
        SELECT id::text, 'competition' AS entity, description_storage_key AS key, description AS fallback FROM competition
        UNION ALL SELECT id::text, 'notice', content_storage_key, content FROM competition_notice
        UNION ALL SELECT id::text, 'club_content', content_storage_key, content FROM club_content
        UNION ALL SELECT id::text, 'experience_post', content_storage_key, content FROM experience_post
      ) SELECT DISTINCT ON (key) id,entity,key,fallback FROM content
      WHERE key IS NOT NULL AND key > ${cursor}
        AND NOT EXISTS (SELECT 1 FROM rich_text_asset_projection p WHERE p.content_storage_key=content.key)
      ORDER BY key LIMIT 100`)).rows;
    if (!rows.length) break;
    for (const row of rows) {
      inspected++;
      if (apply) {
        try {
          const html = await resolveRichTextContent({ entityType: row.entity, entityId: row.id, storageKey: row.key,
            fallbackPlainText: row.fallback, requireStoredContent: true });
          await indexRichTextAssets(row.key, html);
        } catch { failed++; }
      }
    }
    cursor = rows.at(-1)!.key;
  }
  console.log(JSON.stringify({ apply, inspected, failed }));
  if (failed) process.exitCode = 1;
}
void main().catch(() => { console.error("Asset projection backfill failed."); process.exitCode = 1; }).finally(async () => {
  await (globalThis as typeof globalThis & { __competitionPool?: { end(): Promise<void> } }).__competitionPool?.end();
});
