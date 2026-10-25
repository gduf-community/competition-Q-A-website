import{REPOSITORY,WEB_REPOSITORY}from'./admin-gate.mjs';
// Runs in the isolated trusted job as well as the unprivileged build. Never trust
// a caller's ancestry assertion or a manifest's self-reported source identity alone.
export async function verifySourceAncestry(apiSha,webSha,token,fetcher=fetch){
 if(!token||![apiSha,webSha].every(x=>/^[a-f0-9]{40}$/.test(x||'')))throw new Error('SourceAncestryRejected');
 const results=[];
 try{
 for(const [repo,sha]of [[REPOSITORY,apiSha],[WEB_REPOSITORY,webSha]]){
 const response=await fetcher(`https://api.github.com/repos/${repo}/compare/${sha}...main?per_page=1`,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},redirect:'error',signal:AbortSignal.timeout(10000)});
 if(response.status!==200)throw 0;
 const reader=response.body.getReader();const chunks=[];let size=0;
 try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>512*1024)throw 0;chunks.push(r.value);}}finally{await reader.cancel();}
 const data=JSON.parse(Buffer.concat(chunks));
 if(!['ahead','identical'].includes(data.status)||data.merge_base_commit?.sha!==sha||data.base_commit?.sha!==sha)throw 0;
 results.push({repository:repo,sha,ancestorVerified:true});
 }
 return results;
 }catch{throw new Error('SourceAncestryRejected');}
}
