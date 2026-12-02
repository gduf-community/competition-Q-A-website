import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { verifyProject } from "../../scripts/verify-feature.mjs";

test("feature evidence rejects skipped commands missing environments and dirty revisions", async () => {
  const root = await mkdtemp(join(tmpdir(),"feature-evidence-"));
  const git = args => execFileSync("git",args,{cwd:root,stdio:["pipe","pipe","pipe"],
    env:{...process.env,GIT_AUTHOR_NAME:"Synthetic fixture",GIT_AUTHOR_EMAIL:"fixture@example.invalid",GIT_COMMITTER_NAME:"Synthetic fixture",GIT_COMMITTER_EMAIL:"fixture@example.invalid"}});
  git(["init"]); git(["remote","add","origin","https://github.com/example/project.git"]);
  const manifest = {version:1,features:[{id:"flow",description:"Synthetic behavior",documentation:["README.md"],checks:["behavior"]}],
    checks:[{id:"behavior",kind:"command",command:["node","check.mjs"],properties:["flow.assertion"],requires:[],timeoutSeconds:10}]};
  await writeFile(join(root,"governance.json"),JSON.stringify(manifest));
  await writeFile(join(root,".gitignore"),".verification/\n");
  await writeFile(join(root,"check.mjs"),"console.log('# tests 1\\n# skipped 1');\n");
  git(["add","."]); git(["commit","-m","synthetic fixture"]);
  assert.equal((await verifyProject([],root)).status,"incomplete");
  manifest.checks[0].requires=["GOVERNANCE_SYNTHETIC_REQUIRED_ENV"];
  await writeFile(join(root,"governance.json"),JSON.stringify(manifest));
  git(["add","."]); git(["commit","-m","synthetic environment requirement"]);
  const missing = await verifyProject([],root);
  assert.equal(missing.status,"incomplete"); assert.equal(missing.report.execution.checks[0].failureType,"environment");
  manifest.checks[0].requires=[];
  await writeFile(join(root,"governance.json"),JSON.stringify(manifest));
  await writeFile(join(root,"check.mjs"),"console.log('real assertion completed');\n");
  git(["add","."]); git(["commit","-m","synthetic passing command"]);
  assert.equal((await verifyProject([],root)).status,"passed");
  await writeFile(join(root,"uncommitted.txt"),"new source");
  assert.equal((await verifyProject([],root)).status,"incomplete");
});


test("feature preflight rejects wrong Node missing tests and unproven consumer coverage", async () => {
  for (const scenario of ["valid", "wrong-node", "missing-test", "consumer-coverage"]) {
    const root = await mkdtemp(join(tmpdir(),"feature-preflight-"));
    const git = args => execFileSync("git",args,{cwd:root,stdio:["pipe","pipe","pipe"],
      env:{...process.env,GIT_AUTHOR_NAME:"Synthetic fixture",GIT_AUTHOR_EMAIL:"fixture@example.invalid",GIT_COMMITTER_NAME:"Synthetic fixture",GIT_COMMITTER_EMAIL:"fixture@example.invalid"}});
    git(["init"]); git(["remote","add","origin","https://github.com/example/project.git"]);
    await writeFile(join(root,".gitignore"),".verification/\n");
    await writeFile(join(root,".node-version"),scenario==="wrong-node" ? `${Number(process.versions.node.split(".")[0])+1}.0.0` : process.versions.node);
    await writeFile(join(root,"check.mjs"),"import {writeFileSync} from 'node:fs'; writeFileSync('.verification/executed','yes');\n");
    await writeFile(join(root,"present.test.mjs"),"import test from 'node:test'; import {writeFileSync} from 'node:fs'; test('observed execution',()=>writeFileSync('.verification/executed','yes'));\n");
    await mkdir(join(root,"src"));
    await writeFile(join(root,"src/consumer.mjs"),"export const consume = () => true;\n");
    const check={id:"behavior",kind:"command",command:["node","check.mjs"],properties:["flow.assertion"],requires:[],timeoutSeconds:10};
    if(scenario==="missing-test") check.command=["node","--test","present.test.mjs","missing.test.mjs"];
    if(scenario==="consumer-coverage") check.coverage=[{property:"flow.assertion",targets:["src/consumer.mjs#consume"],tests:["present.test.mjs"]}];
    await writeFile(join(root,"governance.json"),JSON.stringify({version:1,features:[{id:"flow",description:"Synthetic behavior",documentation:["README.md"],checks:["behavior"]}],checks:[check]}));
    git(["add","."]); git(["commit","-m","synthetic preflight fixture"]);
    const result=await verifyProject([],root), execution=result.report.execution.checks[0];
    assert.equal(result.status,scenario==="valid"?"passed":"incomplete",scenario);
    if(["wrong-node","missing-test"].includes(scenario)) {
      assert.equal(execution.exitCode,null,scenario);
      assert.equal(execution.failureType,"environment",scenario);
      await assert.rejects(readFile(join(root,".verification/executed")),{code:"ENOENT"});
    } else {
      assert.equal(execution.exitCode,0,scenario);
      assert.equal(await readFile(join(root,".verification/executed"),"utf8"),"yes");
    }
    if(scenario==="consumer-coverage") {
      assert.equal(execution.assertions[0].status,"incomplete");
      assert.equal(execution.failureType,"not_run");
    }
  }
});
