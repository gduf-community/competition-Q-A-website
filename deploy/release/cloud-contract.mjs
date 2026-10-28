// Pure JSON contract renderer. It creates no identity, token, command or cloud object.
const API='gduf-community/competition-Q-A-website';
export function cloudContract(p){return render(p,false);}
export function cloudProposal(p){return render(p,true);}
function render(p,proposal){
 const optional=(value,pattern)=>proposal&&value===null||pattern.test(value||'');
 const workflowShas={'release-deliver':p.deliverSha,'release-event':p.eventSha,'release-invoke':p.invokeSha};
 if(!/^[0-9]+$/.test(p.accountId||'')||!/^i-[a-zA-Z0-9]+$/.test(p.instanceId||'')||!optional(p.commandId,/^c-[a-zA-Z0-9]+$/)
 ||!Object.values(workflowShas).every(sha=>typeof sha==='string'&&/^[a-f0-9]{40}$/.test(sha))||!optional(p.repositoryId,/^[0-9]+$/)||!optional(p.ownerId,/^[0-9]+$/))throw new Error('ContractParametersRequired');
 const issuer='https://token.actions.githubusercontent.com',aud='sts.aliyuncs.com',provider=`acs:ram::${p.accountId}:oidc-provider/competition-github`;
 const workflow=name=>`${API}/.github/workflows/${name}.yml@${workflowShas[name]}`;
 const sub=name=>`repo:${API}:ref:refs/heads/main:job_workflow_ref:${workflow(name)}`;
 const trust=names=>({Version:'1',Statement:[{Effect:'Allow',Action:'sts:AssumeRole',Principal:{Federated:provider},Condition:{StringEquals:{'oidc:iss':issuer,'oidc:aud':aud,'oidc:sub':names.map(sub)}}}]});
 const resources=p.commandId===null?null:[`acs:ecs:cn-heyuan:${p.accountId}:command/${p.commandId}`,`acs:ecs:cn-heyuan:${p.accountId}:instance/${p.instanceId}`];
 const policy=name=>({repositoryId:p.repositoryId,ownerId:p.ownerId,subject:sub(name),jobWorkflowRef:workflow(name),controllerSha:workflowShas[name],
 adminActorIds:['204656371','243102818'],target:p.instanceId});
 return {
 version:1,proposalOnly:proposal,configured:false,productionExecutionEnabled:false,subjectMustMatchRealSignedClaims:true,
 github:{repository:API,oidcSubject:{use_default:false,include_claim_keys:['repo','context','job_workflow_ref']},
  metadataReadRequiredIn:[API,'gduf-community/ai-data-competitions-ui'],crossRepoTokenStatus:'not-created; verify existing token access first; 403 blocks',
  variables:{RELEASE_TRANSPORT_ENABLED:'false',RELEASE_OIDC_PROVIDER_ARN:provider,RELEASE_UPLOAD_ROLE_ARN:`acs:ram::${p.accountId}:role/competition-release-upload`,RELEASE_TARGET_INSTANCE_ID:p.instanceId,RELEASE_COMMAND_ID:p.commandId,RELEASE_INVOKE_ENABLED:'false',RELEASE_INVOKE_ROLE_ARN:`acs:ram::${p.accountId}:role/competition-release-invoke`}},
 provider:{name:'competition-github',url:issuer,clientIds:[aud],fingerprints:null,fingerprintStatus:'must-verify-current-issuer-HTTPS-CA-before-create',issuanceLimitTimeHours:1,jwks:'https://token.actions.githubusercontent.com/.well-known/jwks'},
 uploadRole:{name:'competition-release-upload',policyName:'competition-release-artifacts-v1',trust:trust(['release-deliver','release-event']),permissions:{Version:'1',Statement:[{Effect:'Allow',Action:['oss:PutObject','oss:GetObject'],Resource:[`acs:oss:*:${p.accountId}:aicompetitions/_competition-releases/v1/*`]}]}},
 invokeRole:{name:'competition-release-invoke',policyName:'competition-release-fixed-command-v1',trust:trust(['release-invoke']),permissions:resources?{Version:'1',Statement:[
  {Effect:'Allow',Action:'ecs:InvokeCommand',Resource:resources,Condition:{StringEquals:{'ecs:CommandRunAs':'root'}}},
  {Effect:'Allow',Action:['ecs:DescribeInvocations','ecs:DescribeInvocationResults'],Resource:resources}]}:null},
 command:{name:'competition-release-receiver-v1',type:'RunShellScript',commandId:p.commandId,instanceId:p.instanceId,region:'cn-heyuan',cloudInvocationEnabled:false,enableParameter:false,
  content:'exec /usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/node /opt/competition-release-controller/receiver.mjs',repeatMode:'Once',username:'root',timeout:1200},
 receiver:{policy:{...policy('release-event'),buildSourcePolicy:policy('release-deliver'),executionEnabled:false,stagingEnabled:false,snapshotGate:'blocked'},
  code:'/opt/competition-release-controller',config:'/etc/competition-release/policy.json',state:'/var/lib/competition-release',
  privateDirectories:['sources','inbox','staged'],existingOssCredentials:'/etc/competition/handoff/oss.json',mode:'root-only-0700-files-0600'},
 limits:{totalPayloadAndMetadataBytes:104857600,expandedPairBytes:786432000,archiveEntries:80000,maxFileBytes:134217728,approvalSeconds:900},
 approvalsStillRequired:['verify exact OIDC subject and install identities/policies','cross-repository metadata token if existing token is insufficient','install fixed receiver and root directories/CommandId','enable transport and observe actual signed provenance/peer approval','resolve existing denied snapshot independently','exact production adapter, backup/migrations/switch/rollback execution'],
 };
}
