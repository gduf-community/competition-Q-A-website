// Fixed wake-up only. It never marks a release successful or retries an unknown invoke.
import{checkAdmin}from'./admin-gate.mjs';import{oidc,sts}from'./transport.mjs';import{ecsClient,invokeFixed}from'./cloud-command.mjs';
try{
 const e=process.env;if(e.RELEASE_INVOKE_ENABLED!=='true')throw new Error();
 const admin=await checkAdmin(e);
 const contract={cloudInvocationEnabled:true,region:'cn-heyuan',commandId:e.RELEASE_COMMAND_ID,instanceId:e.RELEASE_TARGET_INSTANCE_ID};
 if(!/^[a-f0-9]{32}$/.test(e.RELEASE_REQUEST_ID||''))throw new Error();
 const credentials=await sts({providerArn:e.RELEASE_OIDC_PROVIDER_ARN,roleArn:e.RELEASE_INVOKE_ROLE_ARN,roleKind:'invoke',token:await oidc('sts.aliyuncs.com'),runId:admin.runId});
 await checkAdmin(e);
 console.log(JSON.stringify(await invokeFixed(await ecsClient(credentials),contract,e.RELEASE_REQUEST_ID,admin.runId)));
}catch{console.error('ReceiverInvocationStoppedOutcomeMustBeChecked');process.exitCode=1;}
