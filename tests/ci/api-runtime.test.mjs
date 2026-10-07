import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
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

test("API staging rejects imports from another runtime or artifact", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-api-boundary-"));
  try {
    fs.mkdirSync(path.join(root, "src/app/api/example"), { recursive: true });
    fs.mkdirSync(path.join(root, "web"));
    fs.writeFileSync(path.join(root, "web/value.ts"), "export const value = 1;");
    fs.writeFileSync(path.join(root, "src/app/api/example/route.ts"), 'import { value } from "../../../../web/value"; export const GET = () => value;');
    assert.throws(() => prepareApi(root), /Dependency outside API source/);
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-api-boundary-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
