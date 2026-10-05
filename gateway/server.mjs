import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const privateHeaders = { 'cache-control':'private, no-store, max-age=0', 'x-content-type-options':'nosniff',
  'x-frame-options':'DENY', 'referrer-policy':'strict-origin-when-cross-origin',
  'strict-transport-security':'max-age=63072000; includeSubDomains; preload',
  'content-security-policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" };
const equal = (a,b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function createPublicGateway(config) {
  const publicOrigin=new URL(config.publicOrigin), businessOrigin=new URL(config.businessOrigin);
  const backend=new URL(config.backendOrigin), frontend=new URL(config.frontendOrigin);
  if ([config.edgeToken,config.backendToken,config.ingestToken].some(value => !value || value.length < 32) ||
      publicOrigin.host === businessOrigin.host || !/^[a-f0-9]{40}$/.test(config.releaseSha)) throw new Error('Invalid controlled gateway configuration');
  for (const url of [publicOrigin,businessOrigin,backend,frontend]) {
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) throw new Error('Gateway origins must be exact HTTPS origins (loopback HTTP only for tests)');
  }
  const cache=new Map(), rates=new Map(); let cacheBytes=0;
  const sendError=(response,status,code) => { response.writeHead(status,{...privateHeaders,...(status === 429 ? {'retry-after':'60'} : {}),'Content-Type':'application/json'}); response.end(JSON.stringify({code})); };
  const sourceHeaders=(ip,origin) => ({'x-gateway-token':config.backendToken,'x-gateway-client-ip':ip,
    'x-forwarded-host':origin.host,'x-forwarded-proto':origin.protocol.slice(0,-1)});
  const readVersion=async ip => {
    const response=await fetch(new URL('/api/portal/generation',backend),{headers:sourceHeaders(ip,publicOrigin),redirect:'manual',signal:AbortSignal.timeout(5000)});
    if (response.status !== 200) throw Object.assign(new Error('Access/version unavailable'),{status:response.status === 403 || response.status === 429 ? response.status : 503});
    const body=await response.json();
    if (body.version !== 1 || typeof body.generation !== 'string' || !/^(?:[a-f0-9]{32}|demo)$/.test(body.generation) || response.headers.has('set-cookie')) throw new Error('Invalid public control response');
    return body.generation;
  };
  return createServer(async (request,response) => {
    try {
      // TLS terminator overwrites these two headers; arbitrary forwarded/geo headers are never used.
      if (!equal(request.headers['x-edge-token'],config.edgeToken)) return sendError(response,403,'UNTRUSTED_INGRESS');
      const ip=request.headers['x-edge-client-ip'];
      if (typeof ip !== 'string' || !isIP(ip)) return sendError(response,400,'INVALID_CLIENT_IP');
      const host=request.headers.host;
      const origin=host === publicOrigin.host ? publicOrigin : host === businessOrigin.host ? businessOrigin : null;
      if (!origin || !request.url?.startsWith('/') || request.url.startsWith('//')) return sendError(response,400,'INVALID_HOST');
      const url=new URL(request.url,origin);
      const rateKey=`${host}:${ip}`, now=Date.now();
      if (rates.size >= 10_000 && !rates.has(rateKey)) {
        for (const [key,value] of rates) if (now-value.start >= 60_000) rates.delete(key);
        if (rates.size >= 10_000) return sendError(response,429,'RATE_LIMITED');
      }
      let rate=rates.get(rateKey); if (!rate || now-rate.start >= 60_000) rate={start:now,count:0};
      rate.count++; rates.set(rateKey,rate);
      if (rates.size > 10_000) for (const [key,value] of rates) if (now-value.start >= 60_000) rates.delete(key);
      if (rates.size > 10_000 || rate.count > (config.rateLimit ?? 120)) return sendError(response,429,'RATE_LIMITED');
      const isPublic=origin === publicOrigin;
      if (isPublic && !['GET','HEAD'].includes(request.method)) return sendError(response,405,'READ_ONLY_PORTAL');
      if (isPublic && (url.pathname.startsWith('/api/') && !/^\/api\/portal\/(?:home|competitions|generation|assets)$/.test(url.pathname) ||
          /^\/(?:admin|me|sign-in|sign-up|forgot-password|reset-password|uploads)(?:\/|$)/.test(url.pathname))) return sendError(response,404,'NOT_FOUND');
      // The business host retains same-origin APIs/Actions and host-only cookies. No shared cache.
      if (!isPublic && !['GET','HEAD','OPTIONS'].includes(request.method)) {
        const supplied=request.headers.origin ?? (request.headers.referer ? new URL(request.headers.referer).origin : '');
        if (supplied !== businessOrigin.origin) return sendError(response,403,'INVALID_ORIGIN');
      }
      const headers=new Headers(sourceHeaders(ip,origin));
      if (!isPublic) for (const name of ['cookie','authorization','origin','referer','x-csrf-token','content-type','accept','next-action','rsc','next-router-state-tree','next-url']) {
        const value=request.headers[name]; if (typeof value === 'string') headers.set(name,value);
      }
      else {
        const accept=request.headers.accept; if (typeof accept === 'string') headers.set('accept',accept);
        for (const name of ['rsc','next-router-state-tree','next-url']) { const value=request.headers[name]; if (typeof value === 'string') headers.set(name,value); }
      }
      let body;
      if (!['GET','HEAD'].includes(request.method)) {
        const chunks=[]; let bytes=0;
        for await (const chunk of request) { bytes+=chunk.length; if (bytes > (config.maxBodyBytes ?? 100*1024*1024)) return sendError(response,413,'BODY_TOO_LARGE'); chunks.push(chunk); }
        body=Buffer.concat(chunks);
      }
      const generation=isPublic ? await readVersion(ip) : null; // Before every cache lookup, including static/image requests.
      const asset=isPublic && url.pathname === '/api/portal/assets' && !url.searchParams.has('check');
      const checkAsset=async () => {
        const check=new URL(url.pathname+url.search,backend); check.searchParams.set('check','1');
        const result=await fetch(check,{headers:sourceHeaders(ip,publicOrigin),redirect:'manual',signal:AbortSignal.timeout(5000)});
        if (result.status !== 200) throw Object.assign(new Error('Asset no longer eligible'),{status:[400,403,404,429].includes(result.status) ? result.status : 503});
        const body=await result.json();
        if (body.version !== url.searchParams.get('version')) throw new Error('Invalid asset control response');
      };
      if (asset) await checkAsset(); // Never turn a cached URL into an authorization grant.
      const cacheable=isPublic && request.method === 'GET' && !request.headers.rsc && !request.headers['next-router-state-tree'] &&
        (asset || !url.pathname.startsWith('/api/') && !url.search && (!request.headers.accept || /text\/html|\*\/\*/.test(request.headers.accept)));
      const key=`${config.releaseSha}:${generation}:${url.pathname}${asset ? url.search : ''}`;
      let entry=cacheable ? cache.get(key) : null;
      let cacheState=entry && now-entry.created < 60_000 ? 'hit' : cacheable ? 'miss' : 'bypass';
      if (cacheState !== 'hit') {
        const target=new URL(url.pathname+url.search, !isPublic || url.pathname.startsWith('/api/') ? backend : frontend);
        // Frontend cannot receive backend credential/IP or business cookies.
        const upstreamHeaders=target.origin === frontend.origin ? new Headers([...headers].filter(([name]) => ['accept','rsc','next-router-state-tree','next-url'].includes(name))) : headers;
        const upstream=await fetch(target,{method:request.method,headers:upstreamHeaders,body,redirect:'manual',signal:AbortSignal.timeout(15_000)});
        const outputHeaders=Object.fromEntries(upstream.headers);
        delete outputHeaders['content-length']; delete outputHeaders['content-encoding'];
        const cookies=upstream.headers.getSetCookie();
        if (isPublic && cookies.length) return sendError(response,502,'PUBLIC_COOKIE_REJECTED');
        if (!isPublic && cookies.some(cookie => /;\s*domain=/i.test(cookie))) return sendError(response,502,'COOKIE_DOMAIN_REJECTED');
        delete outputHeaders['set-cookie'];
        if (!isPublic && upstream.headers.get('content-type')?.includes('text/event-stream')) {
          response.writeHead(upstream.status,{...privateHeaders,...outputHeaders});
          const reader=upstream.body.getReader(); response.on('close',()=>{ void reader.cancel().catch(()=>{}); });
          try { for (;;) { const chunk=await reader.read(); if (chunk.done) break; response.write(chunk.value); } }
          finally { reader.releaseLock(); response.end(); } return;
        }
        if (outputHeaders.location) {
          const redirect=new URL(outputHeaders.location,target);
          if (redirect.origin === backend.origin) outputHeaders.location=new URL(redirect.pathname+redirect.search+redirect.hash,origin).href;
        }
        let bytes;
        if (isPublic) {
          const chunks=[]; let size=0; const reader=upstream.body?.getReader();
          try { if (reader) for (;;) { const chunk=await reader.read(); if (chunk.done) break;
            size+=chunk.value.length; if (size > 25*1024*1024) { await reader.cancel(); return sendError(response,502,'RESPONSE_TOO_LARGE'); } chunks.push(chunk.value); }
            bytes=Buffer.concat(chunks);
          } finally { reader?.releaseLock(); }
        } else bytes=Buffer.from(await upstream.arrayBuffer());
        if (isPublic && generation !== await readVersion(ip)) return sendError(response,503,'CONTENT_CHANGED');
        if (asset) await checkAsset();
        entry={status:upstream.status,headers:outputHeaders,bytes,cookies,created:Date.now()};
        if (cacheable && upstream.status === 200 && bytes.length <= 2*1024*1024 && !/private|no-store/i.test(upstream.headers.get('cache-control') ?? '')) {
          if (cache.has(key)) { cacheBytes-=cache.get(key).bytes.length; cache.delete(key); }
          while (cache.size && (cache.size >= 100 || cacheBytes+bytes.length > 20*1024*1024)) { const old=cache.keys().next().value; cacheBytes-=cache.get(old).bytes.length; cache.delete(old); }
          cache.set(key,entry); cacheBytes+=bytes.length;
        }
      }
      const page=isPublic && request.method === 'GET' && !url.pathname.startsWith('/api/') && entry.headers['content-type']?.includes('text/html') &&
        !request.headers.rsc && !request.headers['next-router-prefetch'] && !String(request.headers.purpose ?? request.headers['sec-purpose'] ?? '').includes('prefetch');
      if (page && entry.status === 200) {
        const event={id:randomUUID(),page:url.pathname,cache:cacheState}; let recorded=false;
        for (let attempt=0;attempt<3;attempt++) {
          const metric=await fetch(new URL('/api/portal/events',backend),{method:'POST',headers:{...sourceHeaders(ip,publicOrigin),authorization:`Bearer ${config.ingestToken}`,'content-type':'application/json'},body:JSON.stringify(event),redirect:'manual',signal:AbortSignal.timeout(5000)}).catch(() => null);
          if (metric?.status === 202) { recorded=true; break; }
          if (metric && metric.status < 500) break;
        }
        if (!recorded) return sendError(response,503,'METRICS_UNAVAILABLE');
      }
      const output={...privateHeaders,...entry.headers,'cache-control':'private, no-store, max-age=0'};
      if (isPublic) { output['x-public-cache']=cacheState; output['x-public-generation']=generation; delete output['access-control-allow-origin']; delete output['access-control-allow-credentials']; }
      if (!isPublic && entry.cookies.length) output['set-cookie']=entry.cookies;
      response.writeHead(entry.status,output); response.end(request.method === 'HEAD' ? undefined : entry.bytes);
    } catch (error) { if (response.headersSent) response.destroy(); else sendError(response,error.status ?? 503,'UNAVAILABLE'); }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gateway=createPublicGateway({publicOrigin:process.env.GATEWAY_PUBLIC_ORIGIN,businessOrigin:process.env.GATEWAY_BUSINESS_ORIGIN,
    backendOrigin:process.env.GATEWAY_BACKEND_ORIGIN,frontendOrigin:process.env.GATEWAY_FRONTEND_ORIGIN,
    edgeToken:process.env.GATEWAY_EDGE_TOKEN,backendToken:process.env.TRUSTED_GATEWAY_TOKEN,
    ingestToken:process.env.PUBLIC_PORTAL_INGEST_TOKEN,releaseSha:process.env.PORTAL_RELEASE_SHA});
  gateway.listen(Number(process.env.PORT ?? 8080),'127.0.0.1');
}
