import{test}from'node:test';import assert from'node:assert/strict';import{readFile}from'node:fs/promises';import{cloudContract,cloudProposal}from'./cloud-contract.mjs';
const input={accountId:'123',instanceId:'i-synthetic',commandId:'c-synthetic',deliverSha:'a'.repeat(40),eventSha:'b'.repeat(40),invokeSha:'c'.repeat(40),repositoryId:'11',ownerId:'22'};
test('contract resources and trust exact, no deployed state or wildcard repository/command',()=>{
 const c=cloudContract(input);
 assert.equal(c.command.enableParameter,false);assert.equal(c.receiver.policy.executionEnabled,false);
 assert.equal(c.uploadRole.permissions.Statement[0].Resource[0],'acs:oss:*:123:aicompetitions/_competition-releases/v1/*');
 assert.equal(c.invokeRole.permissions.Statement[0].Resource.length,2);
 const actions=JSON.stringify([c.uploadRole.permissions,c.invokeRole.permissions]);for(const denied of ['RunCommand','CreateCommand','DeleteObject','FullAccess','ram:'])assert.ok(!actions.includes(denied));
 const workflow=(name,sha)=>`gduf-community/competition-Q-A-website/.github/workflows/release-${name}.yml@${sha}`;
 const subject=(name,sha)=>`repo:gduf-community/competition-Q-A-website:ref:refs/heads/main:job_workflow_ref:${workflow(name,sha)}`;
 assert.equal(c.uploadRole.trust.Statement[0].Action,'sts:AssumeRole');assert.equal(c.invokeRole.trust.Statement[0].Action,'sts:AssumeRole');
 assert.deepEqual(c.uploadRole.trust.Statement[0].Condition.StringEquals['oidc:sub'],[subject('deliver',input.deliverSha),subject('event',input.eventSha)]);
 assert.deepEqual(c.invokeRole.trust.Statement[0].Condition.StringEquals['oidc:sub'],[subject('invoke',input.invokeSha)]);
 assert.equal(c.receiver.policy.subject,subject('event',input.eventSha));assert.equal(c.receiver.policy.jobWorkflowRef,workflow('event',input.eventSha));assert.equal(c.receiver.policy.controllerSha,input.eventSha);
 assert.equal(c.receiver.policy.buildSourcePolicy.subject,subject('deliver',input.deliverSha));assert.equal(c.receiver.policy.buildSourcePolicy.jobWorkflowRef,workflow('deliver',input.deliverSha));assert.equal(c.receiver.policy.buildSourcePolicy.controllerSha,input.deliverSha);
});
test('unknown IDs, missing workflow pins and branch refs cannot render trust policies',()=>{
 assert.throws(()=>cloudContract({...input,accountId:'unknown'}),/Required/);
 for(const render of [cloudContract,cloudProposal]){
  for(const key of ['deliverSha','eventSha','invokeSha'])for(const sha of [undefined,null,'main','074588c','*',123])assert.throws(()=>render({...input,[key]:sha}),/Required/);
  assert.throws(()=>render({...input,deliverSha:undefined,eventSha:undefined,invokeSha:undefined,controllerSha:'a'.repeat(40)}),/Required/);
 }
});
test('unbound proposal contains no fabricated ID or invoke wildcard permission',()=>{
 const pending={...input,commandId:null,repositoryId:null,ownerId:null};
 const c=cloudProposal(pending);assert.equal(c.command.commandId,null);assert.equal(c.invokeRole.permissions,null);
 assert.equal(c.receiver.policy.repositoryId,null);assert.equal(c.productionExecutionEnabled,false);assert.equal(c.github.variables.RELEASE_COMMAND_ID,null);
 assert.throws(()=>cloudContract(pending),/Required/);
 assert.ok(!JSON.stringify(c).includes('command/null'));
});

test('checked-in proposal is generated from pending inputs and matches every reusable workflow pin',async()=>{
 const [pending,proposal,workflow]=await Promise.all([
  readFile(new URL('./cloud-contract.pending.json',import.meta.url),'utf8').then(JSON.parse),
  readFile(new URL('./cloud-proposal.json',import.meta.url),'utf8').then(JSON.parse),
  readFile(new URL('../../.github/workflows/release-deploy.yml',import.meta.url),'utf8'),
 ]);
 assert.deepEqual(proposal,cloudProposal(pending.inputs));
 const pins={deliver:pending.inputs.deliverSha,event:pending.inputs.eventSha,invoke:pending.inputs.invokeSha};
 assert.equal(pins.deliver,'ff71c96aabb7b839a9ea5f65a1d5494703160c51');
 assert.equal(pins.event,'074588c7aa5c41a26f5dae84afc55551bbf8d08d');assert.equal(pins.invoke,pins.event);
 const uses=[...workflow.matchAll(/uses: gduf-community\/competition-Q-A-website\/\.github\/workflows\/release-(deliver|event|invoke)\.yml@(\S+)/g)];
 assert.deepEqual([...new Set(uses.map(match=>match[1]))].sort(),Object.keys(pins).sort());
 for(const [,name,sha]of uses)assert.equal(sha,pins[name]);
});
