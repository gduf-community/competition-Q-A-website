import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

export function verifyPair(api, web, expectedApiSha, expectedWebSha) {
  for (const [manifest, unit, sha, repo] of [[api, "api", expectedApiSha, "competition-Q-A-website"], [web, "web", expectedWebSha, "ai-data-competitions-ui"]]) {
    if (!/^[a-f0-9]{40}$/.test(sha || "") || manifest.version !== 1 || manifest.unit !== unit || manifest.sha !== sha ||
        manifest.repository !== "gduf-community/" + repo || manifest.node !== "v22.23.5" || manifest.platform !== "linux" ||
        !["x64", "arm64"].includes(manifest.arch) || !/^[a-f0-9]{64}$/.test(manifest.payloadSha256 || "")) throw new Error("Invalid runtime identity");
  }
  if (api.companionSha !== web.sha || web.companionSha !== api.sha || api.arch !== web.arch) throw new Error("Runtime pair mismatch");
}
async function verifyPayload(manifestFile, manifest) {
  const hash = createHash("sha256");
  for await (const bytes of fs.createReadStream(path.join(path.dirname(manifestFile), "runtime.tar.gz"))) hash.update(bytes);
  if (hash.digest("hex") !== manifest.payloadSha256) throw new Error("Runtime payload mismatch");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4) throw new Error("Expected API manifest, Web manifest, trusted API SHA, trusted Web SHA");
    const [apiFile, webFile, apiSha, webSha] = args;
    const api = JSON.parse(fs.readFileSync(apiFile, "utf8")), web = JSON.parse(fs.readFileSync(webFile, "utf8"));
    verifyPair(api, web, apiSha, webSha);
    await verifyPayload(apiFile, api);
    await verifyPayload(webFile, web);
    console.log("Verified reciprocal runtime pair and payloads; no staging or activation performed.");
  } catch {
    console.error("Runtime pair verification failed; verify arguments, trusted SHAs, reciprocal companions and payload digests.");
    process.exitCode = 1;
  }
}
