import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyPair } from "../../scripts/verify-runtime-pair.mjs";
const apiSha = "a".repeat(40), webSha = "b".repeat(40);
const shared = { version: 1, node: "v22.24.0", platform: "linux", arch: "x64", payloadSha256: "c".repeat(64) };
const api = { ...shared, unit: "api", repository: "gduf-community/competition-Q-A-website", sha: apiSha, companionSha: webSha };
const web = { ...shared, unit: "web", repository: "gduf-community/ai-data-competitions-ui", sha: webSha, companionSha: apiSha };
test("activation gate requires trusted SHA identity and reciprocal companions on the same architecture", () => {
  verifyPair(api, web, apiSha, webSha);
  for (const patch of [{ companionSha: null }, { companionSha: "d".repeat(40) }, { sha: "d".repeat(40) }, { arch: "arm64" }, { repository: "other/repo" }]) {
    assert.throws(() => verifyPair(api, { ...web, ...patch }, apiSha, webSha));
  }
  assert.throws(() => verifyPair({ ...api, companionSha: null }, web, apiSha, webSha));
  assert.throws(() => verifyPair(api, web, "d".repeat(40), webSha));
});

test("pair verification rejects the previous Node on either side", () => {
  assert.throws(() => verifyPair({ ...api, node: "v22.23.5" }, web, apiSha, webSha), /Invalid runtime identity/);
  assert.throws(() => verifyPair(api, { ...web, node: "v22.23.5" }, apiSha, webSha), /Invalid runtime identity/);
});
