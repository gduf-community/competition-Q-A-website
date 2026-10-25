import{test}from'node:test';import assert from'node:assert/strict';import{verifySourceAncestry}from'./source-ancestry.mjs';
const a='a'.repeat(40),b='b'.repeat(40);
test('isolated controller independently verifies both exact sources are main ancestors',async()=>{
 let count=0;const r=await verifySourceAncestry(a,b,'synthetic',async url=>{count++;const sha=url.includes(a)?a:b;return new Response(JSON.stringify({status:'ahead',base_commit:{sha},merge_base_commit:{sha}}));});assert.equal(count,2);assert.equal(r.length,2);
});
for(const status of ['behind','diverged'])test(`unmerged ${status} is rejected`,async()=>{await assert.rejects(verifySourceAncestry(a,b,'synthetic',async()=>new Response(JSON.stringify({status,base_commit:{sha:a},merge_base_commit:{sha:a}}))),/Rejected/);});
test('lookup failure never trusts input or response message',async()=>{await assert.rejects(verifySourceAncestry(a,b,'synthetic',async()=>new Response('synthetic-secret',{status:403})),e=>e.message==='SourceAncestryRejected');});
