import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { controls, matrix, workingFiles, revisionFiles, sourceGraph, inheritedBaseline, checkInheritance, checkAudit, checkSarif, SCHEMA_ENTRY, SCHEMA_CONTROLS, SHARED_SECURITY_MODULES } from "../../scripts/check-security.mjs";

test("security baseline reads real git blobs and refuses option-like revisions", () => {
  const root = process.cwd(), head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const files = revisionFiles(root, head);
  assert.ok(files.size > 0);
  const first = files.keys().next().value;
  assert.equal(files.get(first), execFileSync("git", ["show", `${head}:${first}`], { encoding: "utf8" }).replaceAll("\r\n", "\n"));
  assert.throws(() => revisionFiles(root, "--output=unsafe"), /complete commit SHA/);
});

const entry = "src/app/api/sample/route.ts";
const guard = "src/lib/security/api-guard.ts#withApiGuard";
const negative = { file: "tests/unit/sample.test.ts", name: "denies anonymous and foreign objects" };

test("script witnesses follow called module functions without following unused bodies or local shadows", () => {
  const script = "scripts/migrate-club-workflow.ts";
  const proof = script + "#migrateClubWorkflow";
  for (const [source, expected] of [
    ["function migrateClubWorkflow(){};async function main(){await migrateClubWorkflow()};main();", true],
    ["function migrateClubWorkflow(){};async function unused(){await migrateClubWorkflow()};", false],
    ["function migrateClubWorkflow(){};async function main(){function migrateClubWorkflow(){};await migrateClubWorkflow()};main();", false],
    ["function migrateClubWorkflow(){};{function migrateClubWorkflow(){};migrateClubWorkflow();}", false],
    ["function migrateClubWorkflow(){};if(true){function migrateClubWorkflow(){};migrateClubWorkflow();}", false],
  ]) {
    const graph = sourceGraph(new Map([[script, source]]));
    assert.equal(Boolean(graph.witnesses(script).get(proof)?.has("audit")), expected);
  }
});

test("asset projection CLI refuses missing explicit database or unknown options before connecting", () => {
  for (const [args, database, expected] of [
    [[], "", /Explicit DATABASE_URL is required/],
    [["--drop"], "postgres://synthetic:synthetic@127.0.0.1:1/asset_backfill_test", /Usage: assets:backfill/],
  ]) {
    assert.throws(() => execFileSync(process.execPath, ["--import", "tsx", "scripts/backfill-rich-text-assets.ts", ...args], {
      env: { ...process.env, DATABASE_URL: database }, stdio: "pipe",
    }), error => expected.test(error.stderr?.toString() ?? ""));
  }
});

test("gallery security evidence follows current SQL and rejects bypassed final qualification", () => {
  const files = workingFiles(process.cwd());
  const route = "src/app/api/awards/years/[year]/[competitionId]/route.ts";
  const ref = "src/server/repositories/award-gallery-repository.ts#finalizeAwardCompetitionPage";
  const graph = sourceGraph(files);
  assert.ok(graph.witnesses(route, "GET").get(ref)?.has("currentPermissions"));
  const bounded = "src/server/repositories/award-gallery-repository.ts#listAwardsByCompetition";
  assert.ok(graph.witnesses(route, "GET").get(bounded)?.has("responseLimit"));
  const digest = graph.entries.get(route).digest;
  const changed = new Map(files);
  changed.set(route, files.get(route).replace("finalizeAwardCompetitionPage(resolved, { levels: selection.levels, excludeLevels: selection.excludeLevels })", "Promise.resolve(resolved)"));
  assert.notEqual(changed.get(route), files.get(route), "mutation must remove the actual qualification call");
  const bypass = sourceGraph(changed);
  assert.notEqual(bypass.entries.get(route).digest, digest);
  assert.ok(!bypass.witnesses(route, "GET").get(ref)?.has("currentPermissions"));
  const policy = JSON.parse(fs.readFileSync(".github/security-policy.json", "utf8"));
  assert.ok(checkInheritance(changed, policy, policy.baseline, "api").some(message => message.startsWith(route + ": new/affected")));
});
const waiver = "not-applicable: This isolated read-only synthetic fixture has no business data or state to mutate.";
test("own hall biography evidence requires the session-scoped reader", () => {
  const files = workingFiles(process.cwd()), route = "src/app/api/me/hall-of-fame/route.ts";
  const ref = "src/server/services/hall-of-fame-enrollment-service.ts#getMyHallOfFame";
  assert.ok(sourceGraph(files).witnesses(route, "GET").get(ref)?.has("sensitiveData"));
  files.set(route, files.get(route).replace("await getMyHallOfFame(sessionUser.id!)", "null"));
  assert.ok(!sourceGraph(files).witnesses(route, "GET").get(ref)?.has("sensitiveData"));
});

test("user update evidence requires a reachable transaction and invalidates bypassed commands", () => {
  const files = workingFiles(process.cwd()), route = "src/app/api/admin/users/[id]/route.ts";
  const ref = "src/server/repositories/user-repository.ts#updateAdminUser";
  const graph = sourceGraph(files);
  assert.ok(graph.witnesses(route, "PATCH").get(ref)?.has("audit"));
  assert.ok(graph.witnesses(route, "PATCH").get(ref)?.has("responseLimit"));
  const changed = new Map(files);
  changed.set(route, files.get(route).replace("await updateAdminUser({", "await bypassedUserCommand({"));
  const bypass = sourceGraph(changed);
  assert.notEqual(bypass.entries.get(route).digest, graph.entries.get(route).digest);
  assert.ok(!bypass.witnesses(route, "PATCH").get(ref)?.has("audit"));
  const policy = JSON.parse(fs.readFileSync(".github/security-policy.json", "utf8"));
  assert.ok(checkInheritance(changed, policy, policy.baseline, "api").some(message => message.startsWith(route + ": new/affected")));
});
function fixture(route = 'import { withApiGuard as guarded } from "@/lib/security/api-guard"; export async function POST(request) { return guarded(request,{auth:true},async()=>new Response("ok")); }') {
  const files = new Map([[entry, route], ["src/lib/security/api-guard.ts", "export async function withApiGuard(request, options, handler) { return handler(); }"], [negative.file, `import {test} from "node:test"; test(${JSON.stringify(negative.name)},()=>{});`]]);
  const proof = { controls: { ...Object.fromEntries(controls.map(name => [name, waiver])), authentication: guard } };
  const policy = { version: 1, unit: "api", baseline: {}, regressionMatrix: Object.fromEntries(matrix.api.map(name => [name, [negative]])), reviews: [{ entry, sha256: sourceGraph(files).entries.get(entry).digest, handlers: { POST: proof }, negativeTests: [negative] }] };
  return { files, policy, proof };
}

test("security inheritance rejects uncovered entries and self-approved baselines", () => {
  const { files, policy } = fixture();
  policy.reviews = [];
  policy.baseline = Object.fromEntries([...sourceGraph(files).entries].map(([name, value]) => [name, value.digest]));
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => /needs current security evidence/.test(message)));
});

test("security inheritance covers API startup and its dynamic dependency closure", () => {
  const { files, policy } = fixture();
  const startup = "src/instrumentation.ts";
  files.set(startup, 'export async function register(){await import("@/lib/db/pool-metrics");}');
  files.set("src/lib/db/pool-metrics.ts", "export const observeDatabasePool = () => null;");
  const digest = sourceGraph(files).entries.get(startup).digest;
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => message.startsWith(startup + ": new/affected")));
  files.set("src/lib/db/pool-metrics.ts", "export const observeDatabasePool = () => {throw new Error('changed');};");
  assert.notEqual(sourceGraph(files).entries.get(startup).digest, digest);
});

function schemaGateFixture() {
  const dbNegative = { file: "tests/database/schema-fixture.test.ts", name: "database constraints reject invalid schema rows" };
  const baseFiles = new Map([
    [entry, 'import {db} from "@/lib/db/client"; import {withApiGuard} from "@/lib/security/api-guard"; export function POST(request){return withApiGuard(request,{auth:true},async()=>new Response(JSON.stringify(db)));}'],
    ["src/lib/db/client.ts", 'import * as schema from "./schema"; export const db = schema;'],
    ["src/lib/db/schema/index.ts", 'export * from "./sample";'],
    ["src/lib/db/schema/sample.ts", "export const schemaVersion = 1;"],
    ["src/lib/db/migrations/0000_init.sql", "CREATE TABLE sample (id int);"],
    ["src/lib/security/api-guard.ts", "export async function withApiGuard(request, options, handler) { return handler(); }"],
    [negative.file, `import {test} from "node:test"; test(${JSON.stringify(negative.name)},()=>{});`],
    [dbNegative.file, `import {test} from "node:test"; test(${JSON.stringify(dbNegative.name)},()=>{});`],
  ]);
  const files = new Map(baseFiles);
  files.set("src/lib/db/schema/sample.ts", "export const schemaVersion = 2;");
  const graph = sourceGraph(files);
  const schemaDigest = graph.entries.get(SCHEMA_ENTRY).digest;
  const affectedRoutes = [...graph.entries.keys()]
    .filter(item => item !== SCHEMA_ENTRY && graph.filesFor(item).some(file => file.startsWith("src/lib/db/schema/")))
    .sort();
  const affectedRoutesSha256 = createHash("sha256").update(affectedRoutes.join("\n")).digest("hex");
  const policy = {
    version: 1,
    unit: "api",
    baseline: {},
    regressionMatrix: Object.fromEntries(matrix.api.map(name => [name, [negative]])),
    reviews: [{
      entry: SCHEMA_ENTRY,
      sha256: schemaDigest,
      scope: "Isolated schema expansion fixture: review covers migration, constraints, PII, rollback and affected routes.",
      migrationPlan: "Apply the additive migration, verify constraints and replay behavior before enabling any reader.",
      rollbackPlan: "Keep new tables and nullable columns in place; roll back application code without dropping business data.",
      dataImpact: "No existing row is rewritten and no PII column is added; old rows keep null schema fields.",
      affectedRoutesSha256,
      affectedRoutes,
      controls: Object.fromEntries(SCHEMA_CONTROLS.map(control => [control, `not-applicable: isolated schema fixture for ${control} has no runtime HTTP entry and no business data.`])),
      negativeTests: [dbNegative, negative],
    }],
  };
  return { baseFiles, files, policy, schemaDigest, dbNegative, affectedRoutes, affectedRoutesSha256 };
}

test("schema-only changes use one schema review instead of every route review", () => {
  const { baseFiles, files, policy } = schemaGateFixture();
  assert.deepEqual(checkInheritance(files, policy, {}, "api", baseFiles), []);
});

test("schema-only changes fail closed when the schema review is missing", () => {
  const { baseFiles, files, policy } = schemaGateFixture();
  policy.reviews = [];
  const errors = checkInheritance(files, policy, {}, "api", baseFiles);
  assert.ok(errors.some(message => message.includes(SCHEMA_ENTRY + ": new/affected entry")));
  assert.equal(errors.some(message => message.includes(entry + ": schema-only change")), false);
});

test("trusted schema-only approvals remain inheritable on a later unchanged PR", () => {
  const { baseFiles: previousFiles, files, policy: basePolicy } = schemaGateFixture();
  const previousPolicy = { ...structuredClone(basePolicy), baseline: {
    [entry]: sourceGraph(previousFiles).entries.get(entry).digest,
  }, reviews: [] };
  const graph = sourceGraph(files);
  const baseline = inheritedBaseline(basePolicy, graph.entries, files, { baseFiles: files, previousFiles, previousPolicy });
  assert.equal(baseline[entry], graph.entries.get(entry).digest);
  assert.deepEqual(checkInheritance(files, basePolicy, baseline, "api", files), []);

  const candidate = new Map(files);
  candidate.set("src/lib/db/client.ts", candidate.get("src/lib/db/client.ts") + "\nexport const bypass = true;");
  assert.ok(checkInheritance(candidate, basePolicy, baseline, "api", files).some(error => error.startsWith(entry + ": new/affected")));
});

test("schema history cannot inherit unapproved entries or non-schema helper changes", () => {
  const { baseFiles: previousFiles, files, policy: basePolicy } = schemaGateFixture();
  const previousPolicy = { ...structuredClone(basePolicy), baseline: {}, reviews: [] };
  const options = { baseFiles: files, previousFiles, previousPolicy };
  assert.equal(inheritedBaseline(basePolicy, sourceGraph(files).entries, files, options)[entry], undefined);
  previousPolicy.baseline[entry] = sourceGraph(previousFiles).entries.get(entry).digest;
  const changed = new Map(files);
  changed.set("src/lib/db/client.ts", changed.get("src/lib/db/client.ts") + "\nexport const unreviewed = true;");
  assert.notEqual(inheritedBaseline(basePolicy, sourceGraph(changed).entries, changed, { ...options, baseFiles: changed })[entry], sourceGraph(changed).entries.get(entry).digest);
});

test("schema history refuses stale approvals and deleted or skipped dedicated evidence", () => {
  const { baseFiles: previousFiles, files, policy: basePolicy, dbNegative } = schemaGateFixture();
  const previousPolicy = { ...structuredClone(basePolicy), baseline: {
    [entry]: sourceGraph(previousFiles).entries.get(entry).digest,
  }, reviews: [] };
  const graph = sourceGraph(files), options = { baseFiles: files, previousFiles, previousPolicy };
  for (const replacement of [undefined, `test(${JSON.stringify(dbNegative.name)}, {skip:true},()=>{});`]) {
    const candidate = new Map(files);
    if (replacement === undefined) candidate.delete(dbNegative.file); else candidate.set(dbNegative.file, replacement);
    assert.notEqual(inheritedBaseline(basePolicy, graph.entries, candidate, options)[entry], graph.entries.get(entry).digest);
  }
  const stale = structuredClone(basePolicy); stale.reviews[0].sha256 = "0".repeat(64);
  assert.notEqual(inheritedBaseline(stale, graph.entries, files, options)[entry], graph.entries.get(entry).digest);
});

test("schema history requires the older route review's own negative evidence", () => {
  const { baseFiles: older, files: base, policy: basePolicy } = schemaGateFixture();
  const dedicated = { file: "tests/unit/schema-old-entry.test.ts", name: "older route still rejects unauthorized access" };
  const source = `test(${JSON.stringify(dedicated.name)},()=>{});`;
  const previousFiles = new Map(older); previousFiles.set(dedicated.file, source);
  const baseFiles = new Map(base); baseFiles.set(dedicated.file, source);
  const previousPolicy = { ...structuredClone(basePolicy), baseline: {}, reviews: [{
    entry, sha256: sourceGraph(previousFiles).entries.get(entry).digest, negativeTests: [dedicated],
  }] };
  const graph = sourceGraph(baseFiles), options = { baseFiles, previousFiles, previousPolicy };
  assert.equal(inheritedBaseline(basePolicy, graph.entries, baseFiles, options)[entry], graph.entries.get(entry).digest);
  for (const replacement of [undefined, `test(${JSON.stringify(dedicated.name)},{skip:true},()=>{});`]) {
    const candidate = new Map(baseFiles);
    if (replacement === undefined) candidate.delete(dedicated.file); else candidate.set(dedicated.file, replacement);
    assert.notEqual(inheritedBaseline(basePolicy, graph.entries, candidate, options)[entry], graph.entries.get(entry).digest);
  }
});

test("route changes next to a schema change still require route security evidence", () => {
  const { baseFiles, files, policy } = schemaGateFixture();
  files.set(entry, files.get(entry) + "\n// route change");
  const errors = checkInheritance(files, policy, {}, "api", baseFiles);
  assert.ok(errors.some(message => message.startsWith(entry + ": new/affected entry")));
});

test("any schema or migration SQL change invalidates the previous schema review digest", () => {
  for (const [file, content] of [
    ["src/lib/db/schema/sample.ts", "export const schemaVersion = 3;"],
    ["src/lib/db/migrations/0000_init.sql", "CREATE TABLE sample (id int, name text);"],
  ]) {
    const { baseFiles, files, policy } = schemaGateFixture();
    files.set(file, content);
    const errors = checkInheritance(files, policy, {}, "api", baseFiles);
    assert.ok(errors.some(message => message.startsWith(SCHEMA_ENTRY + ": new/affected entry")), file);
  }
});

test("schema review requires structured migration evidence and a database test", () => {
  const { baseFiles, files, policy } = schemaGateFixture();
  policy.reviews[0].scope = "";
  policy.reviews[0].migrationPlan = "";
  policy.reviews[0].rollbackPlan = "";
  policy.reviews[0].dataImpact = "";
  policy.reviews[0].affectedRoutes = ["src/app/api/not-real/route.ts"];
  policy.reviews[0].affectedRoutesSha256 = "0".repeat(64);
  policy.reviews[0].negativeTests = [negative];
  const errors = checkInheritance(files, policy, {}, "api", baseFiles);
  assert.ok(errors.some(message => message.includes("schema review needs a concrete scope")));
  assert.ok(errors.some(message => message.includes("schema review needs a concrete migrationPlan")));
  assert.ok(errors.some(message => message.includes("schema review needs a concrete rollbackPlan")));
  assert.ok(errors.some(message => message.includes("schema review needs a concrete dataImpact")));
  assert.ok(errors.some(message => message.includes("affectedRoutesSha256 does not match")));
  assert.ok(errors.some(message => message.includes("affectedRoutes contains entries not in the current schema dependency graph")));
  assert.ok(errors.some(message => message.includes("schema review needs an executable database negative test")));
});

test("removing the whole schema directory requires an explicit schemaRemoval review", () => {
  const { baseFiles, policy } = schemaGateFixture();
  const files = new Map(baseFiles);
  for (const file of [...files.keys()]) {
    if (file.startsWith("src/lib/db/schema/") || file.startsWith("src/lib/db/migrations/")) files.delete(file);
  }
  const errors = checkInheritance(files, policy, {}, "api", baseFiles);
  assert.ok(errors.some(message => message.includes("schema removal requires explicit schemaRemoval review")));
});

function sharedGateFixture(sharedEntry = "shared-security:storage-key") {
  const boundary = SHARED_SECURITY_MODULES[sharedEntry];
  const helper = "src/lib/storage/shared-dependency.ts";
  const otherEntry = "src/app/api/second/route.ts";
  const moduleTest = { file: "tests/unit/shared-boundary.test.ts", name: "shared boundary denies invalid keys and foreign objects" };
  const consumerTest = { file: "tests/runtime/shared-consumers.test.ts", name: "consumers deny unauthorized shared object reads" };
  const { files: baseFiles, policy } = fixture(`import {${boundary.symbol}} from "@/${boundary.file.slice(4, -3)}";
    import {withApiGuard} from "@/lib/security/api-guard";
    export function POST(request){return withApiGuard(request,{auth:true},async()=>${boundary.symbol}("key"));}`);
  baseFiles.set(otherEntry, baseFiles.get(entry));
  baseFiles.set(boundary.file, `import {dependency} from "@/lib/storage/shared-dependency"; export function ${boundary.symbol}(key){return dependency(key);}`);
  baseFiles.set(helper, "export function dependency(key){return key;}");
  for (const item of [moduleTest, consumerTest]) baseFiles.set(item.file,
    `import {test} from "node:test"; import assert from "node:assert/strict"; test(${JSON.stringify(item.name)},()=>{assert.equal(1,1);});`);
  const baseGraph = sourceGraph(baseFiles);
  const baseline = Object.fromEntries([entry, otherEntry].map(name => [name, baseGraph.entries.get(name).digest]));
  const files = new Map(baseFiles);
  files.set(boundary.file, files.get(boundary.file) + "\n// reviewed boundary change");
  const graph = sourceGraph(files);
  const affectedRoutes = [entry, otherEntry].sort();
  const bind = item => ({ ...item, sha256: createHash("sha256").update(files.get(item.file)).digest("hex") });
  policy.reviews = [{
    entry: sharedEntry, sha256: graph.entries.get(sharedEntry).digest,
    scope: "Review the exact shared implementation and its input, authorization and current object boundaries.",
    consumerImpact: "Both unchanged route consumers retain their guards; negative tests exercise invalid and foreign object reads.",
    affectedRoutes, affectedRoutesSha256: createHash("sha256").update(affectedRoutes.join("\n")).digest("hex"),
    controls: Object.fromEntries(boundary.controls.map(control => [control, boundary.file + "#" + boundary.symbol])),
    negativeTests: [bind(moduleTest)], consumerTests: [bind(consumerTest)],
  }];
  return { baseFiles, files, policy, baseline, sharedEntry, boundary, helper, otherEntry, moduleTest, consumerTest };
}

test("reviewed shared security boundaries preserve only approved unchanged consumers", () => {
  for (const sharedEntry of Object.keys(SHARED_SECURITY_MODULES)) {
    const { baseFiles, files, policy, baseline, boundary } = sharedGateFixture(sharedEntry);
    assert.notEqual(sourceGraph(files).entries.get(entry).digest, baseline[entry]);
    assert.deepEqual(checkInheritance(files, policy, baseline, "api", baseFiles), [], boundary.file);
    assert.ok(checkInheritance(files, policy, {}, "api", baseFiles).some(error => error.startsWith(entry + ": new/affected")));
  }
});

test("shared approval cannot hide changed route authorization or another dependency", () => {
  for (const target of [entry, "src/lib/security/api-guard.ts", "src/lib/storage/shared-dependency.ts"]) {
    const { baseFiles, files, policy, baseline } = sharedGateFixture();
    files.set(target, target === entry ? files.get(target).replace("auth:true", "auth:false") : files.get(target) + "\n// unreviewed change");
    // Even a fresh module digest cannot approve changes outside the fixed file boundary.
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(policy.reviews[0].entry).digest;
    const errors = checkInheritance(files, policy, baseline, "api", baseFiles);
    assert.ok(errors.some(error => error.startsWith(entry + ": new/affected")), target);
  }
  const { baseFiles, files, policy, baseline, otherEntry } = sharedGateFixture();
  files.set(entry, files.get(entry).replace("auth:true", "auth:false"));
  const errors = checkInheritance(files, policy, baseline, "api", baseFiles);
  assert.ok(errors.some(error => error.startsWith(entry + ": new/affected")));
  assert.equal(errors.some(error => error.startsWith(otherEntry + ":")), false);
});

test("shared boundary reviews require current code, consumer graph and concrete controls", () => {
  const mutations = [
    policy => { policy.reviews = []; },
    policy => { policy.reviews[0].sha256 = "0".repeat(64); },
    policy => { policy.reviews[0].affectedRoutesSha256 = "0".repeat(64); },
    policy => { policy.reviews[0].affectedRoutes = [entry]; },
    policy => { policy.reviews[0].scope = ""; },
    policy => { policy.reviews[0].consumerImpact = ""; },
    policy => { policy.reviews[0].controls = {}; },
    policy => { for (const control of Object.keys(policy.reviews[0].controls)) policy.reviews[0].controls[control] = waiver; },
  ];
  for (const sharedEntry of Object.keys(SHARED_SECURITY_MODULES)) for (const mutate of mutations) {
    const { baseFiles, files, policy, baseline } = sharedGateFixture(sharedEntry);
    mutate(policy);
    assert.ok(checkInheritance(files, policy, baseline, "api", baseFiles).some(error => error.startsWith(sharedEntry + ":")), mutate.toString());
  }
});

test("shared reviews bind negative and consumer tests to executable current test files", () => {
  for (const field of ["negativeTests", "consumerTests"]) for (const mutation of ["missing", "deleted", "skipped", "todo", "quoted-skip", "computed-skip", "spread-options", "dynamic-options", "no-callback", "edited", "digest", "ci-only"]) {
    const { baseFiles, files, policy, baseline, sharedEntry } = sharedGateFixture();
    const review = policy.reviews[0], evidence = review[field][0];
    if (mutation === "missing") review[field] = [];
    if (mutation === "deleted") files.delete(evidence.file);
    if (mutation === "edited") files.set(evidence.file, files.get(evidence.file).replace("assert.equal(1,1);", ""));
    const disabled = {
      skipped: "{skip:true},()=>{}", todo: "{todo:true},()=>{}", "quoted-skip": '{"skip":true},()=>{}',
      "computed-skip": '{["skip"]:true},()=>{}', "spread-options": "{...options},()=>{}",
      "dynamic-options": "options,()=>{}", "no-callback": "",
    };
    if (Object.hasOwn(disabled, mutation)) {
      files.set(evidence.file, `test(${JSON.stringify(evidence.name)}${disabled[mutation] ? "," + disabled[mutation] : ""});`);
      evidence.sha256 = createHash("sha256").update(files.get(evidence.file)).digest("hex");
    }
    if (mutation === "digest") evidence.sha256 = "0".repeat(64);
    if (mutation === "ci-only") {
      const source = files.get(evidence.file); evidence.file = "tests/ci/only.test.mjs"; files.set(evidence.file, source);
    }
    const errors = checkInheritance(files, policy, baseline, "api", baseFiles);
    assert.ok(errors.some(error => error.startsWith(sharedEntry + ": " + field)), field + ": " + mutation);
  }
});

test("shared digests cover dependencies without granting dependency or removal exemptions", () => {
  const { baseFiles, files, policy, baseline, sharedEntry, boundary, helper } = sharedGateFixture();
  const digest = sourceGraph(files).entries.get(sharedEntry).digest;
  files.set(helper, files.get(helper) + "\n// changed dependency");
  assert.notEqual(sourceGraph(files).entries.get(sharedEntry).digest, digest);
  assert.ok(checkInheritance(files, policy, baseline, "api", baseFiles).some(error => error.startsWith(sharedEntry + ": new/affected")));
  files.delete(boundary.file);
  assert.ok(checkInheritance(files, policy, baseline, "api", baseFiles).some(error => error.includes("boundary was removed")));
});

test("new shared consumers and candidate baselines cannot inherit old route approval", () => {
  const { baseFiles, files, policy, baseline, sharedEntry } = sharedGateFixture();
  const added = "src/app/api/added/route.ts";
  files.set(added, 'export {POST} from "../sample/route";');
  const routes = [...policy.reviews[0].affectedRoutes, added].sort();
  policy.reviews[0].affectedRoutes = routes;
  policy.reviews[0].affectedRoutesSha256 = createHash("sha256").update(routes.join("\n")).digest("hex");
  policy.baseline[added] = sourceGraph(files).entries.get(added).digest;
  const errors = checkInheritance(files, policy, baseline, "api", baseFiles);
  assert.ok(errors.some(error => error.startsWith(added + ": new/affected")));
  assert.equal(errors.some(error => error.startsWith(sharedEntry + ":")), false);
});

test("trusted shared boundary approvals remain inheritable after merge and reject stale evidence", () => {
  const { baseFiles: previousFiles, files, policy: basePolicy, baseline: previousBaseline, sharedEntry, moduleTest, consumerTest } = sharedGateFixture();
  const previousPolicy = { ...structuredClone(basePolicy), baseline: previousBaseline, reviews: [] };
  const graph = sourceGraph(files), options = { baseFiles: files, previousFiles, previousPolicy };
  const baseline = inheritedBaseline(basePolicy, graph.entries, files, options);
  assert.equal(baseline[entry], graph.entries.get(entry).digest);
  assert.deepEqual(checkInheritance(files, basePolicy, baseline, "api", files), []);
  for (const item of [moduleTest, consumerTest]) {
    const candidate = new Map(files); candidate.delete(item.file);
    assert.notEqual(inheritedBaseline(basePolicy, graph.entries, candidate, options)[entry], graph.entries.get(entry).digest);
    assert.ok(checkInheritance(candidate, basePolicy, baseline, "api", files).some(error => error.startsWith(sharedEntry + ":")));
  }
  for (const mutation of ["review", "route", "helper", "unapproved"]) {
    const candidate = new Map(files), policy = structuredClone(basePolicy), previous = structuredClone(previousPolicy);
    if (mutation === "review") policy.reviews[0].sha256 = "0".repeat(64);
    if (mutation === "route") candidate.set(entry, candidate.get(entry).replace("auth:true", "auth:false"));
    if (mutation === "helper") candidate.set("src/lib/storage/shared-dependency.ts", "export const dependency = () => false;");
    if (mutation === "unapproved") previous.baseline = {};
    assert.notEqual(inheritedBaseline(policy, sourceGraph(candidate).entries, candidate, { ...options, baseFiles: candidate, previousPolicy: previous })[entry], sourceGraph(candidate).entries.get(entry).digest, mutation);
  }
  const deletedReview = structuredClone(basePolicy); deletedReview.reviews = [];
  assert.ok(checkInheritance(files, deletedReview, baseline, "api", files).some(error => error.startsWith(sharedEntry + ":")));
});

test("shared history preserves the older route review's dedicated negative tests", () => {
  const { baseFiles: previousFiles, files, policy, baseline } = sharedGateFixture();
  const dedicated = { file: "tests/unit/older-consumer.test.ts", name: "older consumer denies foreign ownership" };
  const source = `test(${JSON.stringify(dedicated.name)},()=>{});`;
  previousFiles.set(dedicated.file, source); files.set(dedicated.file, source);
  const previousPolicy = { ...structuredClone(policy), baseline: {}, reviews: [{
    entry, sha256: baseline[entry], negativeTests: [dedicated],
  }] };
  const graph = sourceGraph(files), options = { baseFiles: files, previousFiles, previousPolicy };
  assert.equal(inheritedBaseline(policy, graph.entries, files, options)[entry], graph.entries.get(entry).digest);
  for (const replacement of [undefined, `test(${JSON.stringify(dedicated.name)},{skip:true},()=>{});`]) {
    const candidate = new Map(files);
    if (replacement === undefined) candidate.delete(dedicated.file); else candidate.set(dedicated.file, replacement);
    assert.notEqual(inheritedBaseline(policy, graph.entries, candidate, options)[entry], graph.entries.get(entry).digest);
  }
});

test("shared history does not require a new review for unchanged unrelated schema", () => {
  const { baseFiles: previousFiles, files, policy, baseline } = sharedGateFixture();
  for (const snapshot of [previousFiles, files]) snapshot.set("src/lib/db/schema/unrelated.ts", "export const unchanged = true;");
  const previousPolicy = { ...structuredClone(policy), baseline, reviews: [] };
  const graph = sourceGraph(files);
  const inherited = inheritedBaseline(policy, graph.entries, files, { baseFiles: files, previousFiles, previousPolicy });
  assert.equal(inherited[entry], graph.entries.get(entry).digest);
});

test("shared and schema changes together require both boundary reviews", () => {
  const shared = sharedGateFixture(), schema = schemaGateFixture();
  const baseFiles = new Map([...shared.baseFiles, ...schema.baseFiles]);
  const route = shared.baseFiles.get(entry) + '\nimport {db} from "@/lib/db/client";';
  baseFiles.set(entry, route);
  const files = new Map(baseFiles);
  files.set(shared.boundary.file, shared.files.get(shared.boundary.file));
  files.set("src/lib/db/schema/sample.ts", schema.files.get("src/lib/db/schema/sample.ts"));
  const graph = sourceGraph(files), baseGraph = sourceGraph(baseFiles);
  const baseline = Object.fromEntries([entry, shared.otherEntry].map(name => [name, baseGraph.entries.get(name).digest]));
  const policy = structuredClone(shared.policy);
  policy.reviews[0].sha256 = graph.entries.get(shared.sharedEntry).digest;
  policy.reviews.push(schema.policy.reviews[0]);
  assert.deepEqual(checkInheritance(files, policy, baseline, "api", baseFiles), []);
  for (const index of [0, 1]) {
    const missing = structuredClone(policy); missing.reviews.splice(index, 1);
    assert.ok(checkInheritance(files, missing, baseline, "api", baseFiles).length);
  }
});

test("security inheritance resolves the real official award and club command guards", () => {
  const graph = sourceGraph(workingFiles(process.cwd()));
  for (const [entry, wrapper] of [
    ["src/app/api/admin/official-awards/[awardId]/void/route.ts", "src/app/api/official-awards-command.ts#officialAwardRequest"],
    ["src/app/api/me/clubs/[clubSlug]/contents/[id]/publish/route.ts", "src/app/api/club-content-command.ts#clubContentCommand"],
  ]) {
    const witnesses = graph.witnesses(entry, "POST");
    assert.ok(witnesses.has(wrapper));
    assert.equal(witnesses.get(wrapper).size, 0);
    assert.ok(witnesses.get(guard)?.has("authentication"));
    assert.ok(witnesses.get(guard)?.has("currentPermissions"));
    const permission = wrapper.includes("official-awards")
      ? "src/server/permissions/official-awards-permissions.ts#assertCanReadOfficialAwards"
      : "src/server/permissions/club-permissions.ts#assertCanManageClubContent";
    assert.deepEqual([...witnesses.get(permission)], ["authorization"]);
  }
});

test("security inheritance follows actual imported aliases and delegated wrappers", () => {
  const { files, policy } = fixture();
  assert.deepEqual(checkInheritance(files, policy, {}, "api"), []);
  files.set("src/app/api/command.ts", 'import {withApiGuard} from "@/lib/security/api-guard"; export function clubContentCommand(){return async request=>withApiGuard(request,{auth:true},async()=>new Response("ok"));}');
  files.set(entry, 'import {clubContentCommand as command} from "../command"; export const POST=command();');
  policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
  policy.reviews[0].handlers.POST.controls.authentication = "src/app/api/command.ts#clubContentCommand";
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => /authentication evidence/.test(message)));
  policy.reviews[0].handlers.POST.controls.authentication = guard;
  assert.deepEqual(checkInheritance(files, policy, {}, "api"), []);
});

test("ordinary entry and helper symbols cannot prove any security control", () => {
  for (const proof of [entry + "#POST", "src/app/api/helper.ts#assertCanReadOfficialAwards"]) {
    const { files, policy } = fixture('import {assertCanReadOfficialAwards} from "../helper"; export function POST(){assertCanReadOfficialAwards(); return Response.json({secret:"private"});}');
    files.set("src/app/api/helper.ts", "export function assertCanReadOfficialAwards(){return true;}");
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
    policy.reviews[0].handlers.POST.controls = Object.fromEntries(controls.map(control => [control, proof]));
    const errors = checkInheritance(files, policy, {}, "api");
    for (const control of controls) assert.ok(errors.some(message => message.includes(control + " evidence")), control);
  }
  const { files, policy } = fixture();
  policy.reviews[0].handlers.POST.controls.authorization = guard;
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => /authorization evidence/.test(message)));
});

test("a session reader cannot prove authentication or current permissions", () => {
  const { files, policy } = fixture('import {getSessionUser} from "@/lib/auth/session"; export async function POST(){await getSessionUser(); return new Response("unguarded");}');
  files.set("src/lib/auth/session.ts", 'export async function getSessionUser(){return {source:"anonymous"};}');
  policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
  for (const control of ["authentication", "currentPermissions"]) {
    policy.reviews[0].handlers.POST.controls[control] = "src/lib/auth/session.ts#getSessionUser";
  }
  const errors = checkInheritance(files, policy, {}, "api");
  for (const control of ["authentication", "currentPermissions"]) {
    assert.ok(errors.some(message => message.includes(control + " evidence does not match")));
  }
});

test("messaging body evidence requires a positive literal limit up to 16 KiB and a returned rejection", () => {
  const file = "src/lib/security/application-json.ts";
  for (const [limit, denial, accepted] of [
    ["16_384", "return input", true], ["16385", "return input", false],
    ["0", "return input", false], ["request.limit", "return input", false], ["1024", "continueWork()", false],
  ]) {
    const { files } = fixture(`import {readLimitedJson} from "@/lib/security/application-json";
      export async function POST(request) { const input = await readLimitedJson(request, "msg", ${limit});
        if(input instanceof Response) ${denial}; return new Response("ok"); }`);
    files.set(file, "export async function readLimitedJson(){return new Response(null,{status:413});}");
    assert.equal(!!sourceGraph(files).witnesses(entry, "POST").get(file + "#readLimitedJson")?.has("bodyLimit"), accepted);
  }
});

test("registration JSON evidence requires an awaited result and an immediate returned Response denial", () => {
  const reader = "src/lib/security/application-json.ts#readApplicationJson";
  for (const [body, accepted] of [
    ['const input=await read(request); if(input instanceof Response)return input;', true],
    ['const input=await read(request).catch(()=>({})); if(input instanceof Response)return input;', true],
    ['await read(request);', false],
    ['const input=read(request); if(input instanceof Response)return input;', false],
    ['const input=await read(request);', false],
    ['let input=await read(request); if(input instanceof Response)return input;', false],
    ['const input=await read(request); if(input instanceof Response)return new Response("ignored");', false],
    ['const input=await read(request); if(other instanceof Response)return input;', false],
    ['const input=await read(request); if(input instanceof FakeResponse)return input;', false],
    ['const input=await read(request); if(input instanceof Response && extra)return input;', false],
    ['const input=await read(request).catch(()=>({approved:true})); if(input instanceof Response)return input;', false],
    ['const input=await read(request).catch(()=>null); if(input instanceof Response)return input;', false],
    ['const input=await read(request).catch(unknown); if(input instanceof Response)return input;', false],
    ['const Response=FakeResponse; const input=await read(request); if(input instanceof Response)return input;', false],
  ]) {
    const { files } = fixture(`import {withApiGuard} from "@/lib/security/api-guard";
      import {readApplicationJson as read} from "@/lib/security/application-json";
      export function POST(request){return withApiGuard(request,{auth:true},async()=>{${body} return new Response("ok");});}`);
    files.set("src/lib/security/application-json.ts", "export async function readApplicationJson(){return new Response(null,{status:413});}");
    assert.equal(sourceGraph(files).witnesses(entry, "POST").get(reader)?.has("bodyLimit") ?? false, accepted, body);
  }
  const { files } = fixture('import {readApplicationJson} from "../lookalike"; export async function POST(request){const input=await readApplicationJson(request);if(input instanceof Response)return input;return new Response("ok");}');
  files.set("src/app/api/lookalike.ts", "export async function readApplicationJson(){return {};}");
  assert.ok(!sourceGraph(files).witnesses(entry, "POST").get("src/app/api/lookalike.ts#readApplicationJson")?.has("bodyLimit"));
});

test("current session evidence requires explicit current authorization and the first adjacent id/401 guard", () => {
  const reader = "src/lib/auth/session.ts#getSessionUser";
  const valid = 'const user=await getSessionUser({requireCurrentAuthorization:true}); if(!user.id)return Response.json({}, {status:401});';
  for (const [body, accepted] of [
    [valid, true],
    [valid.replace("{requireCurrentAuthorization:true}", "{}"), false],
    [valid.replace("true", "false"), false],
    [valid.replace("{requireCurrentAuthorization:true}", "{requireCurrentAuthorization:true,...options}"), false],
    [valid.replace("if(!user.id)return Response.json({}, {status:401});", ""), false],
    [valid.replace("!user.id", "!other.id"), false],
    [valid.replace("!user.id", "!user.name"), false],
    [valid.replace("401", "403"), false],
    [valid.replace("return Response.json", "Response.json"), false],
    ["const before=true; " + valid, false],
    ["if(extra){" + valid + "}", false],
    [valid.replace("const user", "let user"), false],
    [valid.replace("await getSessionUser", "getSessionUser"), false],
    [valid.replace("if(!user.id)", "if(!user.id && extra)"), false],
    [valid.replace("return Response.json", "return FakeResponse.json"), false],
    ["const Response=FakeResponse; " + valid, false],
  ]) {
    const { files } = fixture(`import {getSessionUser} from "@/lib/auth/session"; export async function POST(request){${body}return new Response("private");}`);
    files.set("src/lib/auth/session.ts", "export async function getSessionUser(){return {};}");
    const caps = sourceGraph(files).witnesses(entry, "POST").get(reader);
    for (const control of ["authentication", "currentPermissions"]) assert.equal(caps?.has(control) ?? false, accepted, body);
    assert.equal(caps?.has("authorization") ?? false, false, body);
  }
});

test("registration scope readers need a consumed empty-grant rejection and cannot borrow role capabilities", () => {
  const reader = "src/server/permissions/registration-data-permissions.ts#getRegistrationDataScope";
  for (const [body, accepted] of [
    ['const scope=getRegistrationDataScope(user);if(!scope.grants.length)throw new RegistrationDataError("denied",403);', true],
    ['const scope=getRegistrationDataScope(user);if(!scope.grants.length || extra)throw new RegistrationDataError("denied",403);', true],
    ['getRegistrationDataScope(user);', false],
    ['const scope=getRegistrationDataScope(user);', false],
    ['const scope=getRegistrationDataScope(user);if(scope.grants.length)throw new RegistrationDataError("denied",403);', false],
    ['const scope=getRegistrationDataScope(user);if(!scope.grants.length && extra)throw new RegistrationDataError("denied",403);', false],
    ['const scope=getRegistrationDataScope(user);if(!other.grants.length)throw new RegistrationDataError("denied",403);', false],
    ['const scope=getRegistrationDataScope(user);if(!scope.grants.length)throw new Error("not a denial response");', false],
    ['const scope=getRegistrationDataScope(user);if(!scope.grants.length)throw new RegistrationDataError("wrong",400);', false],
  ]) {
    const { files } = fixture(`import {getRegistrationDataScope,RegistrationDataError} from "@/server/permissions/registration-data-permissions";export function POST(){${body}return new Response("private");}`);
    files.set("src/server/permissions/registration-data-permissions.ts", "export function getRegistrationDataScope(){return {grants:[]};}export class RegistrationDataError extends Error{}");
    const caps = sourceGraph(files).witnesses(entry, "POST").get(reader);
    assert.equal(caps?.has("authorization") ?? false, accepted, body);
    for (const control of controls.filter(control => control !== "authorization")) assert.ok(!caps?.has(control), control);
  }
});

test("registration export audit evidence requires the actual awaited operation", () => {
  const files = workingFiles(process.cwd());
  const exported = "src/app/api/admin/applications/export/route.ts", audit = exported + "#persistExportOutcome";
  const graph = sourceGraph(files);
  assert.deepEqual([...graph.witnesses(exported, "GET").get(audit)], ["audit"]);
  for (const replacement of ["persistExportOutcome(", "void persistExportOutcome(", "await ignoredAudit("]) {
    const changed = new Map(files);
    changed.set(exported, files.get(exported).replace("await persistExportOutcome(", replacement));
    assert.ok(!sourceGraph(changed).witnesses(exported, "GET").get(audit)?.has("audit"), replacement);
  }
});

test("registration evidence resolves each real method and never treats all session or schema readers as guards", () => {
  const files = workingFiles(process.cwd()), graph = sourceGraph(files);
  const reader = "src/lib/security/application-json.ts#readApplicationJson";
  for (const [route, method] of [
    ["src/app/api/applications/route.ts", "POST"],
    ["src/app/api/applications/[id]/route.ts", "PUT"],
    ["src/app/api/applications/[id]/withdraw/route.ts", "POST"],
    ["src/app/api/admin/applications/route.ts", "POST"],
    ["src/app/api/admin/applications/[id]/review/route.ts", "POST"],
  ]) {
    const caps = graph.witnesses(route, method);
    assert.deepEqual([...caps.get(reader)], ["bodyLimit"], route);
    assert.ok(caps.get(guard)?.has("currentPermissions"), route);
  }
  assert.ok(!graph.witnesses("src/app/api/admin/applications/route.ts", "GET").get(reader)?.has("bodyLimit"));
  const session = graph.witnesses("src/app/api/admin/dashboard/route.ts", "GET").get("src/lib/auth/session.ts#getSessionUser");
  assert.deepEqual([...session].sort(), ["authentication", "currentPermissions"]);
  const scoped = graph.witnesses("src/app/api/admin/applications/route.ts", "GET").get("src/server/permissions/registration-data-permissions.ts#getRegistrationDataScope");
  assert.deepEqual([...scoped], ["authorization"]);
});

test("local hoisted functions and aliases cannot impersonate reviewed security mechanisms", () => {
  const mechanisms = [
    [entry, 'import {getSessionUser} from "@/lib/auth/session";', 'const user=await getSessionUser({requireCurrentAuthorization:true});if(!user.id)return Response.json({}, {status:401});', "getSessionUser", "src/lib/auth/session.ts#getSessionUser", ["authentication", "currentPermissions"]],
    [entry, 'import {readApplicationJson as read} from "@/lib/security/application-json";', 'const input=await read(request);if(input instanceof Response)return input;', "read", "src/lib/security/application-json.ts#readApplicationJson", ["bodyLimit"]],
    [entry, 'import {readPrivateUploadService} from "@/server/services/upload-download-service";', "await readPrivateUploadService(request);", "readPrivateUploadService", "src/server/services/upload-download-service.ts#readPrivateUploadService", ["authorization", "currentPermissions", "sensitiveData"]],
    ["src/app/api/admin/applications/export/route.ts", "async function persistExportOutcome(){}", "await persistExportOutcome();", "persistExportOutcome", "src/app/api/admin/applications/export/route.ts#persistExportOutcome", ["audit"]],
  ];
  for (const [route, prefix, call, name, proof, capabilities] of mechanisms) {
    for (const [local, accepted] of [
      ["", true],
      [`function ${name}(){return {};}`, false],
      [`const ${name}=()=>({});`, false],
      [`const {replacement:${name}}={replacement:()=>({})};`, false],
      [`class ${name}{}`, false],
    ]) {
      const files = new Map([
        [route, `${prefix} export async function POST(request){${call}${local}return new Response("private");}`],
        ["src/lib/auth/session.ts", "export function getSessionUser(){}"],
        ["src/lib/security/application-json.ts", "export function readApplicationJson(){}"],
        ["src/server/services/upload-download-service.ts", "export function readPrivateUploadService(){}"],
      ]);
      const caps = sourceGraph(files).witnesses(route, "POST").get(proof);
      for (const capability of capabilities) assert.equal(caps?.has(capability) ?? false, accepted, proof + " " + local);
    }
    if (name === "getSessionUser") continue; // Its consuming id guard must start the method itself.
    const files = new Map([
      [route, `${prefix} import {withApiGuard} from "@/lib/security/api-guard";export function POST(request){return withApiGuard(request,{auth:true},async(${name})=>{${call}return new Response("private");});}`],
      ["src/lib/security/application-json.ts", "export function readApplicationJson(){}"],
      ["src/server/services/upload-download-service.ts", "export function readPrivateUploadService(){}"],
      ["src/lib/security/api-guard.ts", "export function withApiGuard(){}"],
    ]);
    for (const capability of capabilities) assert.ok(!sourceGraph(files).witnesses(route, "POST").get(proof)?.has(capability), proof + " callback parameter");
  }
  const { files } = fixture('import {readApplicationJson as read} from "@/lib/security/application-json";export async function POST(request){const input=await read(request);if(input instanceof Response)return input;return new Response("ok");}export function GET(){function read(){}return new Response("other method");}');
  files.set("src/lib/security/application-json.ts", "export function readApplicationJson(){}");
  assert.ok(sourceGraph(files).witnesses(entry, "POST").get("src/lib/security/application-json.ts#readApplicationJson")?.has("bodyLimit"), "an unrelated method does not shadow this method");
});

test("boolean role predicates prove authorization only when the rejected branch denies access", () => {
  for (const [name, body] of [
    ["ignored result", "canAccessDashboard(sessionUser);"],
    ["unused variable", "const allowed = canAccessDashboard(sessionUser);"],
    ["unrelated condition", "if (canAccessDashboard(sessionUser)) return new Response('allowed');"],
    ["non-denying negative branch", "if (!canAccessDashboard(sessionUser)) return new Response('allowed');"],
  ]) {
    const route = `import {withApiGuard} from "@/lib/security/api-guard";
      import {canAccessDashboard} from "@/lib/auth/authorization";
      export function POST(request){return withApiGuard(request,{auth:true},async ({sessionUser})=>{
        ${body} return new Response("private");
      });}`;
    const { files, policy } = fixture(route);
    files.set("src/lib/auth/authorization.ts", "export function canAccessDashboard(){return false;}");
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
    policy.reviews[0].handlers.POST.controls.authorization = "src/lib/auth/authorization.ts#canAccessDashboard";
    assert.ok(checkInheritance(files, policy, {}, "api").some(error => error.includes("authorization evidence")), name);
  }
  for (const [predicate, denial] of [
    ["canAccessDashboard", 'return new Response("denied",{status:403});'],
    ["isAdminRole", 'throw new Error("Forbidden.");'],
    ["canManageUserRoles", 'throw new Error("Forbidden.");'],
    ["canDeleteUsers", 'throw new Error("Forbidden.");'],
  ]) {
    const route = `import {withApiGuard} from "@/lib/security/api-guard";
      import {${predicate}} from "@/lib/auth/authorization";
      export function POST(request){return withApiGuard(request,{auth:true},async ({sessionUser})=>{
        if (!${predicate}(sessionUser)) { ${denial} }
        return new Response("private");
      });}`;
    const { files, policy } = fixture(route);
    files.set("src/lib/auth/authorization.ts", `export function ${predicate}(){return false;}`);
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
    policy.reviews[0].handlers.POST.controls.authorization = `src/lib/auth/authorization.ts#${predicate}`;
    assert.deepEqual(checkInheritance(files, policy, {}, "api"), [], predicate);
  }
});

test("user administration predicates lose authorization credit when denial is bypassed", () => {
  for (const predicate of ["canManageUserRoles", "canDeleteUsers"]) {
    for (const condition of [`!${predicate}(sessionUser) && false`, `${predicate}(sessionUser)`]) {
      const { files, policy } = fixture(`import {withApiGuard} from "@/lib/security/api-guard";
        import {${predicate}} from "@/lib/auth/authorization";
        export function POST(request){return withApiGuard(request,{auth:true},async ({sessionUser})=>{
          if (${condition}) throw new Error("Forbidden.");
          return new Response("private");
        });}`);
      files.set("src/lib/auth/authorization.ts", `export function ${predicate}(){return false;}`);
      policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
      policy.reviews[0].handlers.POST.controls.authorization = `src/lib/auth/authorization.ts#${predicate}`;
      assert.ok(checkInheritance(files, policy, {}, "api").some(error => error.includes("authorization evidence")));
    }
  }
});

test("club review capabilities stay on the concrete called mechanism and HTTP method", () => {
  const repository = "src/server/repositories/club-repository.ts";
  const schema = "src/lib/validation/club-content-schema.ts";
  for (const [file, symbol, capabilities] of [
    [repository, "assertCurrentClubWriteAuthorization", ["authorization", "currentPermissions"]],
    ...["createClubContentRecord", "updateClubContentRecord", "changeClubContentStatusRecord"].map(symbol => [repository, symbol, ["stateMachine", "audit", "responseLimit"]]),
    [repository, "bindClubAdmin", ["stateMachine", "audit"]],
    [repository, "upsertClubContacts", ["audit"]],
    ...["listClubContents", "listContentsForReview", "listClubAdmins", "getClubContacts"].map(symbol => [repository, symbol, ["responseLimit", "sensitiveData"]]),
    [repository, "getPublishedClubContentById", ["authorization", "currentPermissions", "responseLimit"]],
    [repository, "listPublishedClubContents", ["authorization", "currentPermissions", "responseLimit", "sensitiveData"]],
    ...["createClubContentSchema", "getUpdateClubContentSchema", "clubContentCommandSchema", "upsertContactsSchema"].map(symbol => [schema, symbol, ["schema"]]),
  ]) {
    const route = `import {${symbol} as reviewed} from "@/${file.slice(4).replace(/\.ts$/, "")}";
      export function POST(){return reviewed();} export function GET(){return new Response("empty");}`;
    const files = new Map([[entry, route], [file, `export function ${symbol}(){return null;}`]]);
    const graph = sourceGraph(files), proof = `${file}#${symbol}`;
    assert.deepEqual([...graph.witnesses(entry, "POST").get(proof)].sort(), [...capabilities].sort(), proof);
    assert.equal(graph.witnesses(entry, "GET").has(proof), false, proof + " cannot credit an unrelated method");
    files.set(entry, route.replace("return reviewed();", "return new Response('bypassed');"));
    assert.equal(sourceGraph(files).witnesses(entry, "POST").has(proof), false, proof + " must actually be called");
  }
});

test("compound role guards must reject whenever the role predicate is false", () => {
  const predicate = "canAccessDashboard(sessionUser)";
  const proof = "src/lib/auth/authorization.ts#canAccessDashboard";
  for (const [condition, rejects] of [
    [`!${predicate}`, true],
    [`!!!(${predicate})`, true],
    [`!${predicate} || extra`, true],
    [`!(${predicate} && extra)`, true],
    [`!${predicate} && true`, true],
    [`false || !${predicate}`, true],
    [`!${predicate} && false`, false],
    [`false && !${predicate}`, false],
    [`!${predicate} && extra`, false],
    [`!(${predicate} || extra)`, false],
    [`extra ? !${predicate} : false`, false],
  ]) {
    const { files, policy } = fixture(`import {withApiGuard} from "@/lib/security/api-guard";
      import {canAccessDashboard} from "@/lib/auth/authorization";
      export function POST(request){return withApiGuard(request,{auth:true},async ({sessionUser})=>{
        if (${condition}) return new Response("denied",{status:403});
        return new Response("private");
      });}`);
    files.set("src/lib/auth/authorization.ts", "export function canAccessDashboard(){return false;}");
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
    policy.reviews[0].handlers.POST.controls.authorization = proof;
    const errors = checkInheritance(files, policy, {}, "api");
    assert.equal(errors.some(error => error.includes("authorization evidence")), !rejects, condition);
    if (rejects) assert.deepEqual(errors, [], condition);
  }
});

test("trusted prior reviews inherit only exact snapshots, never candidate self-approval or changed dependencies", () => {
  const route = `import {withApiGuard} from "@/lib/security/api-guard";
    import {canAccessDashboard} from "@/lib/auth/authorization";
    export function POST(request){return withApiGuard(request,{auth:true},async ({sessionUser})=>{
      if (!canAccessDashboard(sessionUser) && false) return new Response("denied",{status:403});
      return new Response("private");
    });}`;
  const { files, policy } = fixture(route);
  const helper = "src/lib/auth/authorization.ts";
  files.set(helper, "export function canAccessDashboard(){return false;}");
  policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
  policy.reviews[0].handlers.POST.controls.authorization = helper + "#canAccessDashboard";
  const dedicated = { file: "tests/unit/entry-only.test.ts", name: "denies this entry" };
  const testSource = `test(${JSON.stringify(dedicated.name)},()=>{});`;
  files.set(dedicated.file, testSource);
  policy.reviews[0].negativeTests.push(dedicated);
  const baseEntries = sourceGraph(files).entries;
  const trustedPolicy = structuredClone(policy);
  const baseline = inheritedBaseline(trustedPolicy, baseEntries, files);
  assert.deepEqual(checkInheritance(files, policy, baseline, "api"), []);

  const staleReview = structuredClone(trustedPolicy);
  staleReview.reviews[0].sha256 = "1".repeat(64);
  assert.equal(inheritedBaseline(staleReview, baseEntries, files)[entry], undefined);

  for (const source of [undefined, `test(${JSON.stringify(dedicated.name)},{skip:true},()=>{});`]) {
    if (source === undefined) files.delete(dedicated.file);
    else files.set(dedicated.file, source);
    const missingTestBaseline = inheritedBaseline(trustedPolicy, baseEntries, files);
    assert.equal(missingTestBaseline[entry], undefined, "deleting or skipping a dedicated negative test cannot inherit approval");
    assert.ok(checkInheritance(files, policy, missingTestBaseline, "api").some(error => error.includes("missing executable negative test evidence")));
  }
  files.set(dedicated.file, testSource);

  files.set(helper, files.get(helper) + "\nexport const changed = true;");
  const changedDigest = sourceGraph(files).entries.get(entry).digest;
  assert.notEqual(changedDigest, baseline[entry]);
  policy.baseline = { [entry]: changedDigest };
  policy.reviews[0].sha256 = changedDigest;
  assert.ok(checkInheritance(files, policy, baseline, "api").some(error => error.includes("authorization evidence")));

  const added = "src/app/api/another/route.ts";
  files.set(added, route);
  const review = structuredClone(policy.reviews[0]);
  review.entry = added; review.sha256 = sourceGraph(files).entries.get(added).digest;
  policy.reviews.push(review); policy.baseline[added] = review.sha256;
  assert.ok(checkInheritance(files, policy, baseline, "api").some(error => error.startsWith(added + "#POST: authorization evidence")));
});

test("guard options fail closed across aliases, overrides and mixed calls", () => {
  for (const options of ["{auth:false}", "{auth:true,...unknown}", "{auth:true,[key]:false}", "{auth:true,auth:false}"]) {
    const { files, policy } = fixture(`import {guarded} from "@/lib/security/barrel"; export function POST(request){return guarded(request,${options},()=>new Response("ok"));}`);
    files.set("src/lib/security/barrel.ts", 'export {withApiGuard as guarded} from "./api-guard";');
    policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
    assert.ok(checkInheritance(files, policy, {}, "api").some(message => /authentication evidence/.test(message)), options);
  }
  const { files } = fixture('import {withApiGuard as guard} from "@/lib/security/barrel"; export function POST(request){return guard(request,{auth:true},()=>new Response("ok"));}');
  files.set("src/lib/security/barrel.ts", 'export {withApiGuard} from "./api-guard";');
  assert.ok(sourceGraph(files).witnesses(entry, "POST").get(guard)?.has("authentication"));
  files.set(entry, 'import {withApiGuard} from "@/lib/security/api-guard"; export function POST(request){if(request.url)return withApiGuard(request,{auth:false},()=>new Response("public")); return withApiGuard(request,{auth:true},()=>new Response("ok"));}');
  assert.equal(sourceGraph(files).witnesses(entry, "POST").get(guard)?.has("authentication"), false);
  files.set(entry, 'import {withApiGuard} from "@/lib/security/api-guard"; export function POST(request){const unused=()=>withApiGuard(request,{auth:true},()=>{}); return new Response("public");}');
  assert.equal(sourceGraph(files).witnesses(entry, "POST").get(guard)?.has("authentication") ?? false, false);
  files.set(entry, 'import {withApiGuard} from "@/lib/security/api-guard"; export function POST(request){return withApiGuard(request,{auth:true,bypassOriginCheck(){return true;}},()=>new Response("ok"));}');
  const witnesses = sourceGraph(files).witnesses(entry, "POST");
  assert.equal(witnesses.get(guard).has("origin"), false);
  assert.equal(witnesses.has("src/lib/security/origin-guard.ts#assertSameOrigin"), false);
});

test("security inheritance rejects commented guards, unused functions and auth false", () => {
  for (const route of [
    `// ${guard}\nexport function POST(){return new Response("ok");}`,
    'import {withApiGuard} from "@/lib/security/api-guard"; function unused(){return withApiGuard(null,{auth:true},()=>{});} export function POST(){return new Response("ok");}',
    'import {withApiGuard} from "@/lib/security/api-guard"; export function POST(request){return withApiGuard(request,{auth:false},()=>new Response("ok"));}',
  ]) {
    const { files, policy } = fixture(route);
    assert.ok(checkInheritance(files, policy, {}, "api").some(message => /authentication evidence/.test(message)));
  }
});

test("security inheritance checks each HTTP method and changed helper closure", () => {
  const { files, policy, proof } = fixture();
  const baseline = Object.fromEntries([...sourceGraph(files).entries].map(([name, state]) => [name, state.digest]));
  files.set("src/lib/security/api-guard.ts", files.get("src/lib/security/api-guard.ts") + "\n// changed authorization");
  assert.ok(checkInheritance(files, policy, baseline, "api").some(message => /needs current/.test(message)));
  files.set(entry, files.get(entry) + '\nexport function GET(){return new Response("unguarded");}');
  policy.reviews[0].sha256 = sourceGraph(files).entries.get(entry).digest;
  policy.reviews[0].handlers.GET = proof;
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => /#GET: authentication/.test(message)));
});

test("barrel re-exports retain HTTP methods, guards and transitive invalidation", () => {
  const { files } = fixture();
  files.set("src/app/api/implementation.ts", files.get(entry));
  files.set("src/app/api/barrel.ts", 'export * from "./implementation";');
  files.set(entry, 'export * from "../barrel";');
  const graph = sourceGraph(files);
  assert.deepEqual(graph.entries.get(entry).methods, ["POST"]);
  assert.ok(graph.witnesses(entry, "POST").get(guard)?.has("authentication"));
  files.set("src/lib/security/api-guard.ts", "export function withApiGuard(){throw new Error('changed');}");
  assert.notEqual(sourceGraph(files).entries.get(entry).digest, graph.entries.get(entry).digest);
});

test("security inheritance rejects missing tests, skipped evidence and Server Actions", () => {
  for (const replacement of ["", `test(${JSON.stringify(negative.name)},{skip:true},()=>{});`, `test(${JSON.stringify(negative.name)},{skip:"later"},()=>{});`]) {
    const { files, policy } = fixture(); files.set(negative.file, replacement);
    assert.ok(checkInheritance(files, policy, {}, "api").some(message => /regression|test evidence/.test(message)));
  }
  const { files, policy } = fixture('"use server"; export async function POST(){}');
  assert.ok(checkInheritance(files, policy, {}, "api").some(message => /Server Actions/.test(message)));
});

test("dependency gate fails closed and exceptions bind advisory, package, version and expiry", () => {
  const report = { metadata: { vulnerabilities: {} }, advisories: { one: { github_advisory_id: "GHSA-test-case-only", module_name: "synthetic", severity: "high", findings: [{ version: "1.0.0" }] } } };
  assert.ok(checkAudit({ error: "offline" }, {}).length);
  assert.ok(checkAudit({ metadata: { vulnerabilities: { high: 1 } }, advisories: {} }, {}).length);
  assert.ok(checkAudit({ metadata: { vulnerabilities: {} }, advisories: { one: { severity: "high" } } }, {}).length);
  assert.ok(checkAudit(report, {}).length);
  const policy = { auditExceptions: [{ id: "GHSA-test-case-only", package: "synthetic", version: "1.0.0", expires: "2026-11-26", reason: "Synthetic existing dependency tracked for a controlled compatibility replacement." }] };
  assert.deepEqual(checkAudit(report, policy, "2026-10-26"), []);
  report.advisories.one.findings[0].version = "1.0.1";
  assert.ok(checkAudit(report, policy, "2026-10-26").length);
  assert.ok(checkAudit(report, policy, "2026-12-26").some(message => /Expired/.test(message)));
});

test("SAST gate rejects high findings, failed analysis and malformed reports", () => {
  assert.ok(checkSarif({}, {}).length);
  assert.ok(checkSarif({ runs: [{}] }, {}).length);
  const report = { runs: [{ tool: { driver: { name: "CodeQL", rules: [{ id: "js/synthetic", properties: { "security-severity": "8.1" } }] } }, results: [{ ruleId: "js/synthetic", level: "warning", locations: [{ physicalLocation: { artifactLocation: { uri: "src/sample.ts" }, region: { startLine: 3 } } }] }] }] };
  assert.ok(checkSarif(report, {}).some(message => /Unaccepted SAST/.test(message)));
  report.runs[0].results = [];
  assert.deepEqual(checkSarif(report, {}), []);
  report.runs[0].invocations = [{ executionSuccessful: false }];
  assert.ok(checkSarif(report, {}).length);
});

test("approval-gated security workflow has isolated credentials, immutable scanners and required failures", () => {
  const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  assert.match(workflow, /pull_request_review:/);
  assert.match(workflow, /types: \[submitted\]/);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\.|contents: write|id-token: write|self-hosted/);
  assert.match(workflow, /security-events: write/);
  assert.match(workflow, /gitleaks_8\.30\.1_linux_x64/);
  assert.match(workflow, /551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb/);
  for (const [, ref] of workflow.matchAll(/uses:\s+[^\s@]+@([^\s#]+)/g)) assert.match(ref, /^[a-f0-9]{40}$/);
});

test("security categories run independently and every job is required even after a failure", () => {
  const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8").replaceAll("\r\n", "\n");
  const source = workflow.slice(workflow.indexOf("\njobs:\n"));
  const starts = [...source.matchAll(/^  ([\w-]+):\n/gm)];
  const jobs = Object.fromEntries(starts.map((match, index) => [match[1], source.slice(match.index, starts[index + 1]?.index)]));
  for (const id of ["security-inheritance", "dependency-audit", "secret-scanning", "sast"]) {
    assert.ok(jobs[id], id);
    assert.doesNotMatch(jobs[id], /continue-on-error:\s*true/);
  }
  assert.match(jobs["security-inheritance"], /run: pnpm run security:check/);
  assert.doesNotMatch(jobs["security-inheritance"], /pnpm audit|gitleaks|codeql-action/);
  assert.match(jobs["dependency-audit"], /pnpm audit --json[\s\S]*?status > 1[\s\S]*?exit "\$status"[\s\S]*?pnpm run security:audit/);
  assert.doesNotMatch(jobs["dependency-audit"], /run security:check|gitleaks|codeql-action/);
  assert.match(jobs["secret-scanning"], /gitleaks.*git \. --log-opts="--diff-merges=first-parent \$range" --redact/);
  assert.doesNotMatch(jobs["secret-scanning"], /pnpm|setup-node|codeql-action/);
  assert.match(jobs.sast, /codeql-action\/analyze[\s\S]*?upload: never[\s\S]*?pnpm run security:sast/);
  for (const id of ["quality", "build", "security-inheritance", "dependency-audit", "secret-scanning", "sast"]) {
    assert.match(jobs[id], /needs: plan\n/);
    assert.match(jobs[id], /ref: \$\{\{ needs\.plan\.outputs\.head_sha \}\}|- \*checkout/);
  }
  assert.match(jobs.quality, /&checkout-history[\s\S]*?fetch-depth: 0/);
  assert.match(jobs["security-inheritance"], /&security-base\s+SECURITY_BASE_SHA: \$\{\{ needs\.plan\.outputs\.base_sha \}\}/);
  assert.match(jobs["security-inheritance"], /- \*checkout-history/);
  assert.match(jobs["secret-scanning"], /env: \*security-base[\s\S]*?- \*checkout-history/);
  assert.ok(jobs.required.includes("if: ${{ always() && (github.event_name == 'workflow_dispatch' || github.event.review.state == 'approved') }}"));
  assert.match(jobs.required, /name: CI required/);
  const report = jobs["report-reviewed-sha"];
  assert.ok(report.includes("needs: [plan, required]"));
  assert.ok(report.includes("statuses: write"));
  assert.ok(report.includes("context='CI approved'"));
  assert.ok(report.includes("HEAD_SHA: ${{ needs.plan.outputs.head_sha }}"));
  assert.ok(report.includes("CI_RESULT: ${{ needs.required.result }}"));
  assert.doesNotMatch(report, /checkout|\buses:/);
  const requiredIds = jobs.required.match(/needs: \[([^\]]+)\]/)[1].split(",").map(id => id.trim()).sort();
  assert.deepEqual(requiredIds, Object.keys(jobs).filter(id => id !== "required" && id !== "report-reviewed-sha").sort());
  assert.doesNotMatch(jobs.required, /continue-on-error/);
  assert.ok(jobs.required.includes("JOBS: ${{ toJSON(needs) }}"));
  const gate = jobs.required.match(/node <<'NODE'\n([\s\S]*?)\n +NODE/)[1];
  for (const result of ["success", "failure", "skipped", "cancelled"]) {
    const needs = { first: { result: "success" }, second: { result } };
    const run = spawnSync(process.execPath, [], { input: gate, env: { JOBS: JSON.stringify(needs) } });
    assert.equal(run.status, result === "success" ? 0 : 1, result);
  }
});
