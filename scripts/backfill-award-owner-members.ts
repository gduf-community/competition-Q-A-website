import { sql } from "drizzle-orm";
import { config as loadEnv } from "dotenv";

import { getDb } from "@/lib/db/client";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

// 获奖成员应始终包含上传者：为历史奖状补齐缺失的 owner 成员行（幂等，可重复执行）。
async function main() {
  const db = getDb();
  const inserted = await db.execute(sql`
    INSERT INTO award_certificate_member
      (award_certificate_id, user_id, added_by, source, status, verified_by, verified_at)
    SELECT
      ac.id,
      ac.user_id,
      ac.user_id,
      'upload',
      CASE WHEN ac.status = 'approved'
        THEN 'verified'::award_member_status
        ELSE 'pending'::award_member_status
      END,
      CASE WHEN ac.status = 'approved' THEN ac.reviewer_id END,
      CASE WHEN ac.status = 'approved' THEN COALESCE(ac.reviewed_at, now()) END
    FROM award_certificate ac
    WHERE NOT EXISTS (
      SELECT 1 FROM award_certificate_member m
      WHERE m.award_certificate_id = ac.id
        AND m.user_id = ac.user_id
    )
  `);
  console.log(
    JSON.stringify({
      target: "award_certificate_member",
      inserted: inserted.rowCount ?? 0,
    }),
  );
}

void main().finally(async () => {
  await (
    globalThis as typeof globalThis & {
      __competitionPool?: { end: () => Promise<void> };
    }
  ).__competitionPool?.end();
});
