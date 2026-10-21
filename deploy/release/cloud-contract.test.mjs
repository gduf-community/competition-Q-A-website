import{test}from'node:test';import assert from'node:assert/strict';import{cloudContract}from'./cloud-contract.mjs';
test('contract resources and trust exact, no deployed state or wildcard repository/command',()=>{
 const c=cloudContract({accountId:'123',instanceId:'i-synthetic',commandId:'c-synthetic',controllerSha:'a'.repeat(40),repositoryId:'11',ownerId:'22'});
 assert.equal(c.command.enableParameter,false);assert.equal(c.receiver.policy.executionEnabled,false);
 assert.equal(c.uploadRole.permissions.Statement[0].Resource[0],'acs:oss:*:123:aicompetitions/_competition-releases/v1/*');
 assert.equal(c.invokeRole.permissions.Statement[0].Resource.length,2);
 const actions=JSON.stringify([c.uploadRole.permissions,c.invokeRole.permissions]);for(const denied of ['RunCommand','CreateCommand','DeleteObject','FullAccess','ram:'])assert.ok(!actions.includes(denied));
 assert.ok(c.uploadRole.trust.Statement[0].Condition.StringEquals['oidc:sub'].every(s=>s.endsWith('@'+'a'.repeat(40))));
});
test('unknown IDs and branch refs cannot render a deployable trust policy',()=>{assert.throws(()=>cloudContract({accountId:'unknown',controllerSha:'main'}),/Required/);});
