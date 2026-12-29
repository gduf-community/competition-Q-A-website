import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { AWARD_LEVEL_TEXT_MAX_LENGTH } from "@/lib/contracts/profiles";
import { sanitizePlainText } from "@/lib/security/text-sanitize";

test("personal award display text uses the same limit and single-line length in Web and API", () => {
  const web = process.env.TEST_WEB_DIRECTORY;
  assert.ok(web && path.isAbsolute(web), "Set TEST_WEB_DIRECTORY to the companion Web checkout");
  const samples = ["", " 甲\r\n 乙\u200b ", "奖".repeat(119), "奖".repeat(120), "奖".repeat(121), "🏅".repeat(60), "<奖>"];
  // Resolve @/lib/contracts/profiles in the Web checkout so a Web-only limit change fails this test.
  const result = execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { awardLevelTextRule } = require("./src/lib/award-level-text.ts");
    const values = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    console.log(JSON.stringify({ max: awardLevelTextRule.max, lengths: values.map(awardLevelTextRule.measure) }));
  `], { cwd: web, input: JSON.stringify(samples), encoding: "utf8" });
  assert.deepEqual(JSON.parse(result), {
    max: AWARD_LEVEL_TEXT_MAX_LENGTH,
    lengths: samples.map(value => sanitizePlainText(value, { allowNewline: false }).length),
  });
});
