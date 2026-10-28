import{test}from'node:test';import assert from'node:assert/strict';import{readFile,mkdtemp,mkdir,writeFile,rm,symlink}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';import{artifactBoundary}from'./deliver-pair.mjs';
const workflow=await readFile(new URL('../../.github/workflows/release-deliver.yml',import.meta.url),'utf8');
test('trusted delivery never executes code from artifact or runs install scripts',()=>{
 assert.match(workflow,/pnpm install --frozen-lockfile --ignore-scripts/);
 assert.match(workflow,/path: untrusted-pair/);
 assert.doesNotMatch(workflow,/run:.*untrusted-pair|working-directory:.*untrusted-pair/);
 assert.match(workflow,/claims.job_workflow_ref !== .*release-deliver.yml@/);
});
test('artifact exact four-file boundary rejects extras and symlinks',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'release-artifact-'));
 try{
 for(const unit of ['api','web']){await mkdir(path.join(root,unit));for(const name of ['runtime.tar.gz','runtime-manifest.json'])await writeFile(path.join(root,unit,name),'synthetic');}
 await artifactBoundary(root);await writeFile(path.join(root,'api','script.sh'),'synthetic');await assert.rejects(artifactBoundary(root),/Rejected/);await rm(path.join(root,'api','script.sh'));
 await rm(path.join(root,'api','runtime.tar.gz'));await symlink('../web/runtime.tar.gz',path.join(root,'api','runtime.tar.gz'));await assert.rejects(artifactBoundary(root),/Rejected/);
 }finally{await rm(root,{recursive:true,force:true});}
});
