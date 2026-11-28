import{test}from'node:test';import assert from'node:assert/strict';import{mkdtemp,mkdir,readFile,writeFile,rm}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';import{spawnSync}from'node:child_process';import{fileURLToPath}from'node:url';import{createHash,generateKeyPairSync,sign}from'node:crypto';import{Readable}from'node:stream';
import{plan}from'./release-plan.mjs';import{uploadPair}from'./upload-pair.mjs';import{receiveQueue}from'./receive-queue.mjs';import{downloadApproved}from'./stage-approved.mjs';import{executeProduction}from'./execution-contract.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
test('synthetic build pair → isolated OSS transport → signed source/peer receipts → download → safe stage; production blocked',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'release-offline-flow-'));
 try{
 const files=new Map(),ledger=path.join(root,'ledger'),inbox=path.join(root,'inbox'),staged=path.join(root,'staged');
 for(const d of [ledger,inbox,staged])await mkdir(d,{mode:0o700});await mkdir(path.join(ledger,'sources'),{mode:0o700});
 const options={apiDir:path.join(root,'api'),webDir:path.join(root,'web'),apiSha:'a'.repeat(40),webSha:'b'.repeat(40),migrationSet:'none',sqlDir:root,requestId:'c'.repeat(32),planPath:path.join(root,'plan.json')};
 for(const unit of ['api','web']){
 const dir=options[unit+'Dir'];await mkdir(dir,{mode:0o700});
 const result=spawnSync('/usr/bin/python3',['-I','-c',`import tarfile,io,sys\nwith tarfile.open(sys.argv[1],'w:gz') as t:\n for n in [sys.argv[2],'ecs-start.mjs']:\n  i=tarfile.TarInfo(n);i.size=9;t.addfile(i,io.BytesIO(b'synthetic'))`,path.join(dir,'runtime.tar.gz'),unit==='api'?'build/api/server.js':'server.js'],{env:{PATH:'/usr/bin:/bin'},encoding:'utf8'});
 assert.equal(result.status,0);
 await writeFile(path.join(dir,'runtime-manifest.json'),JSON.stringify({version:1,unit,repository:'gduf-community/'+(unit==='api'?'competition-Q-A-website':'ai-data-competitions-ui'),sha:options[unit+'Sha'],companionSha:options[(unit==='api'?'web':'api')+'Sha'],payloadSha256:hash(await readFile(path.join(dir,'runtime.tar.gz'))),lockSha256:'d'.repeat(64),node:'v22.23.5',platform:'linux',arch:'x64',server:unit==='api'?'build/api/server.js':'server.js'}));
 }
 const verifiedPlan=await plan(options);await writeFile(options.planPath,JSON.stringify(verifiedPlan,null,2)+'\n',{mode:0o600});
 const clock=100000,client={
 getStream:async key=>{if(!files.has(key))throw Object.assign(new Error(),{code:'NoSuchKey',status:404});return{stream:Readable.from(files.get(key))};},
 put:async(key,file)=>{assert.ok(!files.has(key));files.set(key,await readFile(file));},
 list:async()=>({objects:[...files.keys()].map(name=>({name,lastModified:new Date(clock*1000).toISOString()})),isTruncated:false})};
 const delivery=await uploadPair(client,options);assert.equal(files.size,5);
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});const jwks={keys:[{...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'}]};
 const common={repositoryId:'11',ownerId:'22',controllerSha:'e'.repeat(40),adminActorIds:['204656371','243102818'],target:'synthetic-target'};
 const sourcePolicy={...common,subject:'synthetic-deliver',jobWorkflowRef:'gduf-community/competition-Q-A-website/.github/workflows/release-deliver.yml@'+'e'.repeat(40)};
 const policy={...common,subject:'synthetic-event',jobWorkflowRef:'gduf-community/competition-Q-A-website/.github/workflows/release-event.yml@'+'e'.repeat(40),buildSourcePolicy:sourcePolicy};
 const prefix='_competition-releases/v1/'+options.requestId+'/';
 function signed(name,m,p){const raw=Buffer.from(JSON.stringify(m));const claims={iss:'https://token.actions.githubusercontent.com',aud:'urn:competition-release:sha256:'+hash(raw),repository:'gduf-community/competition-Q-A-website',repository_id:'11',repository_owner_id:'22',repository_visibility:'private',ref:'refs/heads/main',event_name:'workflow_dispatch',run_attempt:'1',sub:p.subject,job_workflow_ref:p.jobWorkflowRef,job_workflow_sha:p.controllerSha,workflow_sha:'f'.repeat(40),iat:clock,nbf:clock,exp:clock+300,actor_id:m.actorId,run_id:m.runId};const data=[{alg:'RS256',typ:'JWT',kid:'fixture'},claims].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');files.set(prefix+name+'.json',raw);files.set(prefix+name+'.jwt',Buffer.from(data+'.'+sign('RSA-SHA256',Buffer.from(data),privateKey).toString('base64url')));}
 signed('source',{version:1,actorId:'204656371',runId:'1',releaseId:options.requestId,expiresAt:clock+120,plan:verifiedPlan},sourcePolicy);
 for(const[actorId,runId,operation,nonce]of[['204656371','2','initiate','1'],['243102818','3','approve','2']])signed('events/'+runId,{version:2,actorId,runId,operation,nonce:nonce.repeat(32),requestId:options.requestId,releaseDigest:delivery.releaseDigest,target:policy.target,expiresAt:clock+120,requestExpiresAt:clock+900},policy);
 const received=await receiveQueue({client,policy,jwks,ledgerRoot:ledger,now:()=>clock});assert.equal(received.sourcesVerified,1);assert.equal(received.accepted,2);
 const downloaded=await downloadApproved(client,{ledgerRoot:ledger,inboxRoot:inbox,policy,now:()=>clock});
 const worker=fileURLToPath(new URL('./safe-stage.py',import.meta.url));
 const result=spawnSync('/usr/bin/python3',['-I','-c',`import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('safe_stage',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nprint(json.dumps(m.stage_pair(sys.argv[2],sys.argv[3],json.loads(sys.stdin.read()),100000)))`,worker,downloaded.inbox,staged],{env:{PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1'},input:JSON.stringify(downloaded.state),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);const receipt=JSON.parse(result.stdout);assert.equal(receipt.releaseDigest,delivery.releaseDigest);assert.equal(receipt.staged,true);assert.equal(receipt.productionExecutionAllowed,false);
 await assert.rejects(executeProduction(receipt),/ProductionDisabled/);
 }finally{await rm(root,{recursive:true,force:true});}
});
