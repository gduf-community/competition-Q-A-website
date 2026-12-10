import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import * as tar from "tar";
import { packageRuntime } from "../../scripts/package-runtime.mjs";

const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8").replaceAll("\r\n", "\n");
const candidate = "a".repeat(40);

test("CI validates and uploads runtime artifacts without any deployment capability", () => {
  assert.match(workflow, /permissions:\s*\n  contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /uses: actions\/upload-artifact@/);
  assert.doesNotMatch(workflow, /\b(?:promote|deploy|deployment|environment):|contents: write|actions: write|heads\/production|updateRef|secrets\.|pull_request_target|workflow_run:/);
  assert.doesNotMatch(workflow, /cache: pnpm/);
});

test("runtime CLI rejects missing, malformed and mismatched candidate SHA before packaging", () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const script = path.resolve("scripts/package-runtime.mjs");
  const run = (candidateSha, eventSha) => spawnSync(process.execPath, [script, "api"], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 10000,
    env: {
      ...process.env,
      CI_CANDIDATE_SHA: candidateSha,
      GITHUB_SHA: eventSha,
      GITHUB_REPOSITORY: "gduf-community/competition-Q-A-website",
    },
  });

  const missing = run("", "");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing or invalid runtime candidate SHA/);

  // A populated CI candidate must not silently fall back to the event/merge SHA.
  const malformed = run("not-a-sha", head);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /Missing or invalid runtime candidate SHA/);

  const stale = run("0".repeat(40), head);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Runtime source SHA mismatch: expected/);
  assert.match(stale.stderr, /checked out/);
});

test("runtime packaging produces verifiable payload and refuses environment contamination or external links", async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"competition-runtime-package-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,"deploy/ecs"),{recursive:true});
  fs.writeFileSync(path.join(root,"deploy/ecs/start-runtime.mjs"),"// synthetic launcher");
  fs.mkdirSync(path.join(root,"scripts"),{recursive:true});
  fs.writeFileSync(path.join(root,"scripts/api-runtime-env.mjs"),"// synthetic validator");
  fs.writeFileSync(path.join(root,"scripts/probe-oss.mjs"),"// synthetic probe");
  fs.writeFileSync(path.join(root,"scripts/verify-runtime-pair.mjs"),"// synthetic pair gate");
  for(const role of ["web","api"]){
    const next=path.join(root,role==="web"?".next":"build/api/.next");
    const standalone=path.join(next,"standalone");
    const server=path.join(standalone,role==="web"?"":"build/api");
    fs.mkdirSync(server,{recursive:true}); fs.writeFileSync(path.join(server,"server.js"),"console.log('synthetic')");
    fs.mkdirSync(path.join(next,"static"),{recursive:true});fs.writeFileSync(path.join(next,"static/fixture.js"),"synthetic");
    fs.writeFileSync(path.join(root,"pnpm-lock.yaml"),"synthetic lock");
    const repo="gduf-community/"+(role==="web"?"ai-data-competitions-ui":"competition-Q-A-website");
    const manifest=await packageRuntime(root,role,candidate,repo);
    const bytes=fs.readFileSync(path.join(root,"build/release/runtime.tar.gz"));
    assert.equal(manifest.payloadSha256,createHash("sha256").update(bytes).digest("hex"));
    const listed=[];await tar.list({file:path.join(root,"build/release/runtime.tar.gz"),onentry:entry=>listed.push(entry.path)});
    assert.ok(listed.some(name=>name.endsWith("/server.js")));
    assert.ok(listed.some(name=>name.endsWith("/ecs-start.mjs")));
    if (role === "api") assert.ok(listed.some(name=>name.endsWith("/oss-probe.mjs")));
    await assert.rejects(()=>packageRuntime(root,role,"bad",repo),/identity/);
    fs.writeFileSync(path.join(server,".env.local"),"synthetic contamination");
    await assert.rejects(()=>packageRuntime(root,role,candidate,repo),/Environment file/);
    fs.rmSync(path.join(server,".env.local"));
    // Reproduce Next's source junction/partial pnpm link without carrying source paths into the tar.
    const installed=path.join(root,"node_modules/.pnpm/synthetic@1/node_modules/synthetic-package");fs.mkdirSync(installed,{recursive:true});
    fs.writeFileSync(path.join(installed,"package.json"),'{"name":"synthetic-package"}');fs.writeFileSync(path.join(installed,"index.js"),"synthetic");
    const traced=path.join(standalone,"node_modules/synthetic-package");fs.mkdirSync(path.dirname(traced),{recursive:true});
    fs.symlinkSync(installed,traced,process.platform==="win32"?"junction":"dir");
    await packageRuntime(root,role,candidate,repo);
    const portable=[];await tar.list({file:path.join(root,"build/release/runtime.tar.gz"),onentry:entry=>portable.push(entry.path)});
    assert.ok(portable.some(name=>name.endsWith("/synthetic-package/index.js")));
    const entries=[];await tar.list({file:path.join(root,"build/release/runtime.tar.gz"),onentry:entry=>{if(entry.type==="SymbolicLink")entries.push({name:entry.path,target:entry.linkpath});}});
    assert.ok(entries.some(entry=>entry.name.endsWith("/node_modules/synthetic-package")&&entry.target.startsWith(".pnpm/")));
    assert.ok(entries.every(entry=>!path.isAbsolute(entry.target)&&!entry.target.includes(root)));
    const external=path.join(root,"outside");fs.mkdirSync(external,{recursive:true});
    const link=path.join(standalone,"outside-link");fs.symlinkSync(external,link,process.platform==="win32"?"junction":"dir");
    await assert.rejects(()=>packageRuntime(root,role,candidate,repo),/External runtime/);fs.unlinkSync(link);
  }
});
