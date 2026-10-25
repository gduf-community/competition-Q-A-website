import{test}from'node:test';import assert from'node:assert/strict';import{cloudContract,cloudProposal}from'./cloud-contract.mjs';
test('contract resources and trust exact, no deployed state or wildcard repository/command',()=>{
 const c=cloudContract({accountId:'123',instanceId:'i-synthetic',commandId:'c-synthetic',controllerSha:'a'.repeat(40),repositoryId:'11',ownerId:'22'});
 assert.equal(c.command.enableParameter,false);assert.equal(c.receiver.policy.executionEnabled,false);
 assert.equal(c.uploadRole.permissions.Statement[0].Resource[0],'acs:oss:*:123:aicompetitions/_competition-releases/v1/*');
 assert.equal(c.invokeRole.permissions.Statement[0].Resource.length,2);
 const actions=JSON.stringify([c.uploadRole.permissions,c.invokeRole.permissions]);for(const denied of ['RunCommand','CreateCommand','DeleteObject','FullAccess','ram:'])assert.ok(!actions.includes(denied));
 assert.ok(c.uploadRole.trust.Statement[0].Condition.StringEquals['oidc:sub'].every(s=>s.endsWith('@'+'a'.repeat(40))));
});
test('unknown IDs and branch refs cannot render a deployable trust policy',()=>{assert.throws(()=>cloudContract({accountId:'unknown',controllerSha:'main'}),/Required/);});
test('unbound proposal contains no fabricated ID or invoke wildcard permission',()=>{
 const input={accountId:'1908878677479450',instanceId:'i-f8zahg7wd8kz6t2rl25d',commandId:null,controllerSha:'3f7857d5840c363c16b1e690f822f94e2acf3862',repositoryId:null,ownerId:null};
 const c=cloudProposal(input);assert.equal(c.command.commandId,null);assert.equal(c.invokeRole.permissions,null);
 assert.equal(c.receiver.policy.repositoryId,null);assert.equal(c.productionExecutionEnabled,false);assert.equal(c.github.variables.RELEASE_COMMAND_ID,null);
 assert.throws(()=>cloudContract(input),/Required/);
 assert.ok(!JSON.stringify(c).includes('command/null'));
});
