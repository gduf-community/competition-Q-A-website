import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";

const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n").trim();
const pkg = JSON.parse(read("package.json"));
const workflow = read(".github/workflows/ci.yml");

test("framework gate rejects the vulnerable cache release even with matching exact pins", () => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), "framework-security-"));
  try {
    fs.mkdirSync(path.join(directory, "scripts"));
    fs.writeFileSync(path.join(directory, "scripts/check-framework.mjs"), read("scripts/check-framework.mjs"));
    for (const next of ["16.4.4", "16.4.5", "16.4.6"]) {
      const versions = { next, "eslint-config-next": next, react: "19.2.3", "react-dom": "19.2.3", "@types/react": "19.2.7", "@types/react-dom": "19.2.3" };
      fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({
        dependencies: { next, react: versions.react, "react-dom": versions["react-dom"] },
        devDependencies: { "eslint-config-next": next },
      }));
      for (const [name, version] of Object.entries(versions)) {
        const target = path.join(directory, "node_modules", name);
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, "package.json"), JSON.stringify({ version }));
      }
      const result = spawnSync(process.execPath, ["scripts/check-framework.mjs"], { cwd: directory, encoding: "utf8" });
      if (next === "16.4.4") {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /GHSA-mfr8-8qww-v76h/);
      } else assert.equal(result.status, 0, result.stderr);
    }
  } finally {
    assert.ok(path.resolve(directory).startsWith(path.join(path.resolve(tmpdir()), "framework-security-")));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("development, frozen installation and CI use one exact toolchain", () => {
  assert.equal(pkg.engines.node, read(".node-version"));
  assert.equal(pkg.packageManager, "pnpm@10.34.5");
  assert.match(read(".npmrc"), /^engine-strict=true$/m);
  assert.equal(fs.existsSync(new URL("../../package-lock.json", import.meta.url)), false);
  assert.match(workflow, /node-version-file: \.node-version/);
  assert.equal((workflow.match(/uses: pnpm\/action-setup@/g) ?? []).length, 1);
  assert.equal("pnpm@" + workflow.match(/version: "(\d+\.\d+\.\d+)"/)[1], pkg.packageManager);
  assert.match(workflow, /&install[\s\S]*?pnpm install --frozen-lockfile\n +git diff --exit-code HEAD -- package.json pnpm-lock.yaml\n +pnpm run check:framework/);
  assert.doesNotMatch(workflow, /pnpm install(?! --frozen-lockfile)/);
});

test("local CI requires every phase and preserves the permission regression", () => {
  assert.equal(pkg.scripts.ci, "pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build");
  assert.equal(pkg.scripts.build, "node scripts/build-api.mjs");
  assert.equal(pkg.scripts.start, "node scripts/start-api.mjs");
  assert.equal(pkg.scripts["build:api"], "pnpm build");
  assert.equal(pkg.scripts["start:api"], "pnpm start");
  assert.doesNotMatch(pkg.scripts.start, /migrat|next start/);
  assert.match(pkg.scripts.test, /^pnpm run test:permissions && /);
  assert.doesNotMatch(pkg.scripts.ci + pkg.scripts.test, /--if-present|\|\|/);
  for (const phase of ["lint", "typecheck", "test", "build"]) assert.match(workflow, new RegExp(`run: pnpm ${phase === "test" ? "test" : `run ${phase}`}\\b`));
  assert.doesNotMatch(workflow, /run:.*(?:pnpm (?:run )?start|seed|db:push)/);
});

test("API CI only runs after approved review or manual dispatch, without CD", () => {
  const trigger = workflow.split("\npermissions:")[0];
  assert.match(trigger, /workflow_dispatch:/);
  assert.match(trigger, /base_sha:/);
  assert.match(trigger, /pull_request_review:/);
  assert.match(trigger, /types: \[submitted\]/);
  assert.doesNotMatch(trigger, /^  (?:pull_request|push|pull_request_target|workflow_run):/m);
  const plan = workflow.split("\n  plan:\n")[1].split("\n  quality:\n")[0];
  assert.ok(plan.includes("if: ${{ github.event_name == 'workflow_dispatch' || github.event.review.state == 'approved' }}"));
  assert.doesNotMatch(plan, /checkout|uses:|run: pnpm/);
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow, /promote:|contents: write|inputs\.deploy|secrets\./);
});

test("CI pins a live approved PR or explicit manual pair before any checkout", t => {
  const script = workflow.match(/node --input-type=module <<'NODE'\n([\s\S]*?)\n +NODE/)[1];
  const root = fs.mkdtempSync(path.join(tmpdir(), "ci-candidate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const head = "a".repeat(40), base = "b".repeat(40), web = "c".repeat(40);
  const pr = { number: 4, head: { sha: head }, base: { sha: base, ref: "main" }, state: "open", draft: false };
  const review = { state: "approved", commit_id: head };
  const event = { pull_request: pr, review };
  const run = (payload, live = pr, companion = web) => {
    fs.writeFileSync(path.join(root, "event.json"), JSON.stringify(payload));
    fs.writeFileSync(path.join(root, "output"), "");
    const mock = `globalThis.fetch = async () => Response.json(${JSON.stringify(live)});\n`;
    const result = spawnSync(process.execPath, ["--input-type=module"], {
      cwd: root, input: mock + script, encoding: "utf8",
      env: {
        GITHUB_EVENT_NAME: payload.review ? "pull_request_review" : "workflow_dispatch",
        GITHUB_EVENT_PATH: "event.json", GITHUB_STEP_SUMMARY: "summary", GITHUB_OUTPUT: "output",
        GITHUB_SHA: head, WEB_SHA: companion,
      },
    });
    const output = fs.readFileSync(path.join(root, "output"), "utf8");
    if (result.status !== 0) assert.equal(output, "", result.stderr);
    return { ...result, output };
  };
  for (const payload of [event, { inputs: { base_sha: base } }, { inputs: {} }]) {
    const result = run(payload);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `head_sha=${head}\nbase_sha=${payload.review || payload.inputs.base_sha ? base : head}\nweb_sha=${web}\n`);
  }
  for (const change of [{ state: "closed" }, { draft: true }, { head: { sha: base } },
    { base: { sha: head, ref: "main" } }, { base: { ...pr.base, ref: "other" } }]) {
    assert.match(run(event, { ...pr, ...change }).stderr, /updated, closed or retargeted/);
  }
  assert.match(run({ ...event, review: { ...review, commit_id: base } }).stderr, /Approval is not/);
  assert.match(run({ inputs: { base_sha: "main" } }).stderr, /Invalid base_sha/);
  assert.match(run(event, pr, "0".repeat(40)).stderr, /Invalid companion_web_sha/);
});

test("the packaged API and HTTP regressions share one build and the pinned Web commit", () => {
  const build = workflow.split("\n  build:\n")[1].split("\n  security-inheritance:\n")[0];
  assert.equal((build.match(/run: pnpm run build\b/g) ?? []).length, 1);
  assert.ok(build.includes("CI_CANDIDATE_SHA: ${{ needs.plan.outputs.head_sha }}"));
  assert.ok(build.includes("COMPANION_WEB_SHA: ${{ needs.plan.outputs.web_sha }}"));
  assert.ok(build.includes("ref: ${{ needs.plan.outputs.web_sha }}"));
  assert.match(build, /run: pnpm run build[\s\S]*?package-runtime\.mjs api[\s\S]*?run: pnpm run test:db[\s\S]*?run: pnpm run test:http/);
  assert.match(build, /run: pnpm run test:contracts/);
  assert.equal((build.match(/node --import tsx --test tests\/runtime\/security-http\.test\.ts/g) ?? []).length, 2);
  assert.match(build, /TEST_SEARCH_REGEX_ENABLED=true/);
});
