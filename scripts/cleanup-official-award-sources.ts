import { isOfficialAwardSourceReferenced } from "../src/server/repositories/official-awards-import-repository";
import { deleteOfficialAwardSource, listOldOfficialAwardSources } from "../src/lib/storage/official-awards";
import type { Pool } from "pg";

// Explicit operator job; no timer/startup hook and no sourced-object retention policy changes.
async function main() {
  if (process.argv.slice(2).some(v => v !== "--apply")) throw new Error("Only --apply is supported");
  let orphaned = 0, deleted = 0;
  try {
    for (const key of await listOldOfficialAwardSources(new Date(Date.now() - 24 * 60 * 60_000))) {
      if (await isOfficialAwardSourceReferenced(key)) continue;
      orphaned++;
      if (process.argv.includes("--apply")) {
        // Recheck immediately before deletion. Any DB/storage error aborts without exposing names/keys.
        if (!await isOfficialAwardSourceReferenced(key)) { await deleteOfficialAwardSource(key); deleted++; }
      }
    }
    console.log(JSON.stringify({ dryRun: !process.argv.includes("--apply"), orphaned, deleted }));
  } finally {
    await (globalThis as typeof globalThis & { __competitionPool?: Pool }).__competitionPool?.end();
  }
}
main().catch(() => { console.error("Private source cleanup failed; no sensitive details logged."); process.exitCode = 1; });
