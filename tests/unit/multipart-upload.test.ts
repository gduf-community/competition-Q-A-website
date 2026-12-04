import { test, after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { parsePrivateMultipart, acquireUploadSlot, MultipartUploadError } from '../../src/lib/storage/multipart-upload';
import { assertFileContentMatchesExtension, resolveMimeTypeFromBytes } from '../../src/lib/storage/file-security';
// Windows 下 os.tmpdir() 读取 TEMP 而非 TMPDIR。两个测试文件并行跑在独立子进程，
// 只设 TMPDIR 会共享真实系统临时目录，互相看到对方在途的 competition-upload-* 目录。
// 三个环境变量都指向隔离目录，结束后恢复。
const previousTmp:Record<string,string|undefined>={};
const isolatedTmp=mkdtempSync(tmpdir()+'/upload-fixture-');
for(const k of ['TMPDIR','TEMP','TMP']){previousTmp[k]=process.env[k];process.env[k]=isolatedTmp;}
after(()=>{for(const k of ['TMPDIR','TEMP','TMP']){if(previousTmp[k]===undefined)delete process.env[k];else process.env[k]=previousTmp[k];}rmSync(isolatedTmp,{recursive:true,force:true});});
const dirs=async()=> (await readdir(tmpdir())).filter(n=>n.startsWith('competition-upload-')).sort();
function request(sizes:number[], signal?:AbortSignal, malformed=false) {
 const boundary='fixture-boundary';
 async function* chunks(){for(let i=0;i<sizes.length;i++){
  yield Buffer.from(`${i?'\r\n':''}--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="../../fiction.pdf"\r\nContent-Type: application/pdf\r\n\r\n`);
  let left=sizes[i];while(left){const b=Buffer.alloc(Math.min(left,65536),65);if(left===sizes[i])b.write('%PDF');yield b;left-=b.length;}
 }if(!malformed)yield Buffer.from(`\r\n--${boundary}--\r\n`);}
 return new Request('http://fixture.invalid/api/uploads',{method:'POST',headers:{'content-type':`multipart/form-data; boundary=${boundary}`},body:Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>,duplex:'half',signal} as RequestInit);
}
test('private spool: exact single/total boundaries, no path trust, mode and cleanup',async()=>{
 const before=await dirs();
 const parsed=await parsePrivateMultipart(request(Array(5).fill(20*1024*1024)),new AbortController().signal);
 try{assert.deepEqual(parsed.files.map(f=>f.size),Array(5).fill(20*1024*1024));const added=(await dirs()).filter(n=>!before.includes(n));assert.equal(added.length,1);
 // NTFS 不暴露 POSIX 权限位（恒报 0o666），仅在有权限位的平台断言目录 0o700 / 文件 0o600。
 if(process.platform!=='win32'){assert.equal((await stat(tmpdir()+'/'+added[0])).mode&511,448);assert.equal((await stat(tmpdir()+'/'+added[0]+'/0')).mode&511,384);}
 assertFileContentMatchesExtension(parsed.files[0].name,new Uint8Array(await parsed.files[0].arrayBuffer()));}finally{await parsed.cleanup();}
 assert.deepEqual(await dirs(),before);
});
test('over single, total, count and malformed multipart all clean up',async()=>{
 const before=await dirs();
 for(const [sizes,malformed] of [[ [20*1024*1024+1],false],[Array(6).fill(18*1024*1024),false],[Array(11).fill(32),false],[[32],true]] as [number[],boolean][]){
  await assert.rejects(parsePrivateMultipart(request(sizes,undefined,malformed),new AbortController().signal),MultipartUploadError);assert.deepEqual(await dirs(),before);
 }
});
test('cancelled body cleans up and slot rejects concurrency then releases',async()=>{
 const before=await dirs(),c=new AbortController();c.abort();await assert.rejects(parsePrivateMultipart(request([1024],c.signal),c.signal));assert.deepEqual(await dirs(),before);
 const release=acquireUploadSlot();assert.throws(acquireUploadSlot,e=>e instanceof MultipartUploadError&&e.code==='UPLOAD_BUSY');release();release();acquireUploadSlot()();
});
test('declared PDF MIME cannot bypass real signature validation',()=>{
 assert.throws(()=>assertFileContentMatchesExtension('fiction.pdf',new Uint8Array([0,1,2,3])));
});
test('mid-stream cancellation cleans an already-created spool',async()=>{
 const before=await dirs(),controller=new AbortController();
 async function* chunks(){yield Buffer.from('--cancel\r\nContent-Disposition: form-data; name="files"; filename="fixture.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF');await new Promise(r=>setTimeout(r,20));controller.abort();}
 const req=new Request('http://fixture.invalid',{method:'POST',headers:{'content-type':'multipart/form-data; boundary=cancel'},body:Readable.toWeb(Readable.from(chunks())) as ReadableStream<Uint8Array>,duplex:'half'} as RequestInit);
 await assert.rejects(parsePrivateMultipart(req,controller.signal));assert.deepEqual(await dirs(),before);
});
test('field order is accepted; duplicate and unknown fields are rejected without residue',async()=>{
 const before=await dirs();
 for(const bad of [false,'duplicate','unknown']){
  const form=new FormData();form.append('files',new Blob(['%PDF-1.7\n'],{type:'application/pdf'}),'fixture.pdf');form.append('scope','competition');
  if(bad)form.append(bad==='duplicate'?'scope':'unexpected','competition');
  const req=new Request('http://fixture.invalid',{method:'POST',body:form});
  if(bad)await assert.rejects(parsePrivateMultipart(req,new AbortController().signal),e=>e instanceof MultipartUploadError&&e.code==='INVALID_MULTIPART');
  else{const parsed=await parsePrivateMultipart(req,new AbortController().signal);assert.equal(parsed.fields.get('scope'),'competition');await parsed.cleanup();}
  assert.deepEqual(await dirs(),before);
 }
});
test('synthetic ENOSPC after directory creation returns 503 and cleans up',async()=>{
 const {readFileSync}=await import('node:fs');const {createRequire}=await import('node:module');const ts=await import('typescript');const {Writable}=await import('node:stream');
 const require=createRequire(import.meta.url),before=await dirs();
 const source=readFileSync('src/lib/storage/multipart-upload.ts','utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 const mod={exports:{}};
 const resolver=(name:string)=>name==='node:fs'?{createWriteStream:()=>new Writable({write(_chunk,_encoding,done){done(Object.assign(new Error('SyntheticDiskFailure'),{code:'ENOSPC'}));}})}:name==='./upload-policy'?{MAX_FILES_PER_REQUEST:10,MAX_SINGLE_FILE_SIZE_BYTES:20*1048576,MAX_TOTAL_SIZE_BYTES:100*1048576}:require(name);
 new Function('require','module','exports',js)(resolver,mod,mod.exports);
 const fixture=mod.exports as {parsePrivateMultipart:typeof parsePrivateMultipart;acquireUploadSlot:typeof acquireUploadSlot};
 const release=fixture.acquireUploadSlot();
 try{await assert.rejects(fixture.parsePrivateMultipart(request([1024]),new AbortController().signal),(e:unknown)=>!!e&&typeof e==='object'&&'status' in e&&'code' in e&&e.status===503&&e.code==='UPLOAD_TEMPORARY_STORAGE');}finally{release();}
 assert.deepEqual(await dirs(),before);fixture.acquireUploadSlot()();
});
test('local storage close failure still removes only its exclusively-created file',async()=>{
 const {readFileSync}=await import('node:fs');const {createRequire}=await import('node:module');const ts=await import('typescript');
 const require=createRequire(import.meta.url),source=readFileSync('src/lib/storage/local-storage.ts','utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 const mod={exports:{}};let removed=0,opened=0;
 const resolver=(name:string)=>name==='node:fs/promises'?{mkdir:async()=>{},open:async(_p:string,flag:string)=>{assert.equal(flag,'wx');opened++;return {writeFile:async()=>{},close:async()=>{throw Error('SyntheticCloseFailure')}};},rm:async()=>{removed++;}}:name==='@/lib/storage/public-url'?{buildUploadPublicUrlFromKey:()=>''}:name==='@/lib/storage/storage-key'||name==='./storage-key'?{sanitizeSegment:(s:string)=>s,resolveUploadVisibilityByScope:()=> 'private'}:name==='./file-security'?{resolveMimeTypeFromBytes}:require(name);
 new Function('require','module','exports',js)(resolver,mod,mod.exports);
 await assert.rejects((mod.exports as {saveLocalFile:(input:unknown)=>Promise<unknown>}).saveLocalFile({scope:'avatar',file:{name:'synthetic.pdf',arrayBuffer:async()=>new ArrayBuffer(1)}}));assert.equal(opened,1);assert.equal(removed,1);
});
test('current Web club-cover multipart fields are accepted unchanged',async()=>{
 const form=new FormData();form.set('scope','club');form.set('clubSlug','synthetic-club');form.set('files',new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'}),'fixture.png');
 const parsed=await parsePrivateMultipart(new Request('http://fixture.invalid/api/uploads',{method:'POST',body:form}),new AbortController().signal);
 try{assert.deepEqual([...parsed.fields],[['scope','club'],['clubSlug','synthetic-club']]);assert.equal(parsed.files.length,1);assert.equal(parsed.files[0].type,'image/png');}finally{await parsed.cleanup();}
});
