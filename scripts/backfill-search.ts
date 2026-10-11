import { sql } from "drizzle-orm";
import { config as loadEnv } from "dotenv";
import { getDb } from "@/lib/db/client";
import { makeSearchProjection } from "@/lib/server/search-sql";

loadEnv({ path: ".env.local" }); loadEnv({ path: ".env" });
async function main() {
  const db = getDb();
  let updated = 0;
  while (true) {
    const batch = await db.transaction(async tx => {
      const rows = (await tx.execute<{ id: string; title: string; category: string; department: string }>(sql`
        SELECT id, title, category, department FROM competition WHERE search_text IS NULL ORDER BY id LIMIT 100 FOR UPDATE`)).rows;
      for (const row of rows) await tx.execute(sql`UPDATE competition SET search_text = ${JSON.stringify(makeSearchProjection({ title: row.title, category: row.category, department: row.department }))}::jsonb WHERE id = ${row.id}`);
      return rows.length;
    });
    updated += batch;
    if (!batch) break;
  }
  console.log(JSON.stringify({ target: "competitions", updated }));
  updated = 0;
  while (true) {
    const batch = await db.transaction(async tx => {
      const rows = (await tx.execute<{ id: string; title: string; body: string }>(sql`
        SELECT id, title, body FROM question WHERE search_text IS NULL ORDER BY id LIMIT 100 FOR UPDATE`)).rows;
      for (const row of rows) await tx.execute(sql`UPDATE question SET search_text = ${JSON.stringify(makeSearchProjection({ title: row.title, body: row.body }))}::jsonb WHERE id = ${row.id}`);
      return rows.length;
    });
    updated += batch;
    if (!batch) break;
  }
  console.log(JSON.stringify({ target: "questions", updated }));
}
void main().finally(async () => {
  await (globalThis as typeof globalThis & { __competitionPool?: { end: () => Promise<void> } }).__competitionPool?.end();
});
