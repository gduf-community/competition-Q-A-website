import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { prepareApi } from "../../scripts/build-api.mjs";

test("API staging retains every HTTP route and shared rule without Web or credentials", () => {
  const staged = prepareApi(process.cwd(), "api-test");
  const inventory = JSON.parse(fs.readFileSync(path.join(staged.output, "api-inputs.json"), "utf8"));
  assert.ok(inventory.routes.length > 90);
  assert.ok(inventory.modules.includes("src/server/services/application-service.ts"));
  assert.ok(inventory.modules.includes("src/lib/auth/auth.ts"));
  assert.ok(inventory.modules.includes("src/lib/db/client.ts"));
  assert.ok(inventory.routes.some(route => route.path === "/api/health"));
  assert.ok(inventory.modules.every(file => !file.startsWith("src/components/") && !file.startsWith("src/actions/")));
  assert.ok(!fs.existsSync(path.join(staged.output, ".env.local")));
  assert.ok(!fs.existsSync(path.join(staged.output, "src/app/page.tsx")));
  assert.ok(!fs.readFileSync(new URL("../../scripts/start-api.mjs", import.meta.url), "utf8").includes("apply-migration"));
  // Next staging must remove obsolete routes after a source deletion.
  fs.writeFileSync(path.join(staged.output, "stale-secret.txt"), "synthetic");
  prepareApi(process.cwd(), "api-test");
  assert.ok(!fs.existsSync(path.join(staged.output, "stale-secret.txt")));
});
