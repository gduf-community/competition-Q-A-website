// Trusted isolated job only. Never import, execute or extract build artifacts.
import {randomBytes,createHash}from'node:crypto';import {readdir,lstat,mkdtemp,writeFile,appendFile,rm}from'node:fs/promises';import path from'node:path';import{tmpdir}from'node:os';import{pathToFileURL}from'node:url';
import{verifySourceAncestry}from'./source-ancestry.mjs';import{getInstallationToken}from'./github-app.mjs';
import{checkAdmin}from'./admin-gate.mjs';import{plan}from'./release-plan.mjs';import{uploadPair}from'./upload-pair.mjs';import{oidc,sts,ossClient,objectKey,putVerifiedFile}from'./transport.mjs';
export async function artifactBoundary(root){
 const expected=['api','web'];if(JSON.stringify((await readdir(root)).sort())!==JSON.stringify(expected))throw new Error('ArtifactRejected');
 for(const kind of expected){const d=path.join(root,kind);const st=await lstat(d);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('ArtifactRejected');
 if(JSON.stringify((await readdir(d)).sort())!==JSON.stringify(['runtime-manifest.json','runtime.tar.gz']))throw new Error('ArtifactRejected');
 for(const name of await readdir(d)){const s=await lstat(path.join(d,name));if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw new Error('ArtifactRejected');}}
}
export async function deliver(env=process.env){
 if(env.RELEASE_TRANSPORT_ENABLED!=='true')throw new Error('DeliveryDisabled');
 let temporary;
 try{
 const admin=await checkAdmin(env);await verifySourceAncestry(env.RELEASE_API_SHA,env.RELEASE_WEB_SHA,await getInstallationToken(env));await artifactBoundary('untrusted-pair');
 temporary=await mkdtemp(path.join(tmpdir(),'release-deliver-'));
 const options={apiDir:'untrusted-pair/api',webDir:'untrusted-pair/web',apiSha:env.RELEASE_API_SHA,webSha:env.RELEASE_WEB_SHA,
 migrationSet:env.RELEASE_MIGRATION_SET,sqlDir:'src/lib/db/migrations',requestId:randomBytes(16).toString('hex'),planPath:path.join(temporary,'plan.json')};
 const verified=await plan(options);await writeFile(options.planPath,JSON.stringify(verified,null,2)+'\n',{flag:'wx',mode:0o600});
 const credentials=await sts({providerArn:env.RELEASE_OIDC_PROVIDER_ARN,roleArn:env.RELEASE_UPLOAD_ROLE_ARN,token:await oidc('sts.aliyuncs.com',env),runId:admin.runId});
 const client=await ossClient(credentials);const result=await uploadPair(client,options);
 await checkAdmin(env);
 const source=Buffer.from(JSON.stringify({version:1,actorId:admin.actorId,runId:admin.runId,releaseId:options.requestId,expiresAt:Math.floor(Date.now()/1000)+240,plan:verified}));
 const jwt=Buffer.from(await oidc('urn:competition-release:sha256:'+createHash('sha256').update(source).digest('hex'),env));
 for(const[name,bytes]of [['source.json',source],['source.jwt',jwt]]){const file=path.join(temporary,name);await writeFile(file,bytes,{flag:'wx',mode:0o600});await putVerifiedFile(client,objectKey(options.requestId,name),file,{bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')},32768);}
 // Source JWT must first be verified while current. This is not a deployment receipt.
 return {...result,sourceAssertionDelivered:true,requestExpiresAt:Math.floor(Date.now()/1000)+900};
 }finally{if(temporary)await rm(temporary,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{const result=await deliver();if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,`request_id=${result.requestId}\nrelease_digest=${result.releaseDigest}\nrequest_expires=${result.requestExpiresAt}\n`);console.log(JSON.stringify(result));}catch(e){console.error('PairDeliveryStopped:',e?.message||e);process.exitCode=1;}}
