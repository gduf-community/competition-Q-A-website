import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { oidc, sts, objectKey, putVerifiedFile } from './transport.mjs';
const env={ACTIONS_ID_TOKEN_REQUEST_URL:'https://pipelines.actions.githubusercontent.com/test',ACTIONS_ID_TOKEN_REQUEST_TOKEN:'synthetic-secret'};
test('OIDC fixed HTTPS endpoint and audience, secret not in URL',async()=>{
  const value=await oidc('sts.aliyuncs.com',env,async(u,o)=>{
    assert.equal(u.searchParams.get('audience'),'sts.aliyuncs.com');assert.ok(!String(u).includes('synthetic-secret'));
    assert.equal(o.redirect,'error');return new Response(JSON.stringify({value:'a.b.c'}));
  });assert.equal(value,'a.b.c');
});
test('OIDC untrusted host and failures are redacted',async()=>{
  await assert.rejects(oidc('sts.aliyuncs.com',{...env,ACTIONS_ID_TOKEN_REQUEST_URL:'https://attacker.example/'},()=>{throw 0;}),/OidcUnavailable/);
  await assert.rejects(oidc('sts.aliyuncs.com',env,async()=>new Response('synthetic-secret',{status:403})),e=>e.message==='OidcUnavailable');
});
test('STS constrained upload role, no credential logging or response passthrough',async()=>{
  const input={providerArn:'acs:ram::123:oidc-provider/github',roleArn:'acs:ram::123:role/competition-release-upload',token:'synthetic-jwt',runId:'10'};
  const c=await sts(input,async(u,o)=>{
    assert.equal(u,'https://sts.aliyuncs.com/');assert.equal(o.body.get('Action'),'AssumeRoleWithOIDC');
    return new Response(JSON.stringify({Credentials:{AccessKeyId:'synthetic-id',AccessKeySecret:'synthetic-secret',SecurityToken:'synthetic-sts',Expiration:new Date(Date.now()+900000).toISOString()}}));
  });assert.equal(c.stsToken,'synthetic-sts');
  await assert.rejects(sts({...input,roleArn:'acs:ram::123:role/admin'},()=>{throw 0;}),/StsUnavailable/);
  await assert.rejects(sts(input,async()=>new Response('synthetic-secret')),e=>e.message==='StsUnavailable');
});
test('object key whitelist rejects paths and unknown files',()=>{
  assert.ok(objectKey('a'.repeat(32),'api/runtime.tar.gz').startsWith('_competition-releases/v1/'));
  for(const name of ['../secret','api/.env','events/x.json','plan.json/evil'])assert.throws(()=>objectKey('a'.repeat(32),name));
});
test('OSS exact readback, forbid-overwrite, existing mismatch, uncertain put has no retry',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'release-transfer-'));
  try{
    const file=path.join(dir,'synthetic');const body=Buffer.from('synthetic-only');await writeFile(file,body);
    const expected={bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')};
    let remote=null, puts=0, failPut=false;
    const client={getStream:async()=>{if(!remote)throw Object.assign(new Error(),{code:'NoSuchKey',status:404});return {stream:Readable.from(remote)};},
      put:async(k,f,o)=>{puts++;assert.equal(o.headers['x-oss-forbid-overwrite'],'true');assert.equal(o.headers['Content-MD5'],createHash('md5').update(body).digest('base64'));remote=await readFile(f);if(failPut)throw new Error('synthetic-secret');}};
    const key=objectKey('a'.repeat(32),'api/runtime.tar.gz');
    assert.equal((await putVerifiedFile(client,key,file,expected)).created,true);
    assert.equal((await putVerifiedFile(client,key,file,expected)).created,false);assert.equal(puts,1);
    remote=Buffer.from('different');await assert.rejects(putVerifiedFile(client,key,file,expected),/Stopped/);assert.equal(puts,1);
    remote=null;failPut=true;await assert.rejects(putVerifiedFile(client,key,file,expected),e=>e.message==='ObjectTransferStopped');assert.equal(puts,2);
    assert.equal((await putVerifiedFile(client,key,file,expected)).created,false);assert.equal(puts,2);
  }finally{await rm(dir,{recursive:true,force:true});}
});
