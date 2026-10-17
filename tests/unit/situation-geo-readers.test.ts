import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import path from "node:path";

// Each scenario starts a fresh process because missing/invalid readers are cached for its lifetime.
function probe(scenario: string) {
  const moduleUrl = pathToFileURL(path.join(process.cwd(), "src/lib/security/situation-geo.ts")).href;
  const script = `
    import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
    import Module from 'node:module';
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'geo-reader-test-'));
    const directory=path.join(root,'data/geoip/maxmind'); fs.mkdirSync(directory,{recursive:true});
    const reads=[]; const load=Module._load;
    const replies={city:{country:{iso_code:'CN'},subdivisions:[{iso_code:'GD'}],city:{names:{'zh-CN':'广州'}},location:{longitude:113,latitude:23}},country:{country:{iso_code:'CN'}},asn:{autonomous_system_organization:'Synthetic ISP'}};
    Module._load=function(...args){if(args[0]==='maxmind')return {Reader:class{constructor(buffer){this.kind=buffer.toString(); reads.push(this.kind); if(this.kind==='broken')throw new Error('bad file');}get(){return replies[this.kind];}}};return load.apply(this,args);};
    const write=(kind,value=kind)=>fs.writeFileSync(path.join(directory,'GeoLite2-'+({city:'City',country:'Country',asn:'ASN'}[kind])+'.mmdb'),value);
    for(const kind of ['city','country','asn'])write(kind);
    const previous=process.cwd();process.chdir(root);
    try {
      const imported=await import(${JSON.stringify(moduleUrl)}); const geo=imported.default||imported;
      ${scenario}
    } finally {process.chdir(previous);fs.rmSync(root,{recursive:true,force:true});}
  `;
  return JSON.parse(execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    encoding: "utf8", windowsHide: true, env: { ...process.env, WEB_TRUSTED_ORIGIN: "", SECURITY_GEO_CIDR_MAP: JSON.stringify([{cidr:"192.0.2.0/24",country:"CN",province:"GD"}]) },
  }));
}

test("policy lookup loads City once and full enrichment preserves ISP without Country", () => {
  const result = probe(`
    const policy=geo.resolveSituationGeo({ip:'9.9.9.9',includeIsp:false});
    const policyReads=[...reads];
    const full=geo.resolveSituationGeo({ip:'9.9.9.9'});
    await Promise.all(Array.from({length:8},()=>geo.resolveSituationGeo({ip:'::ffff:9.9.9.9'})));
    console.log(JSON.stringify({policy,policyReads,full,reads}));`);
  assert.deepEqual(result.policyReads, ["city"]);
  assert.deepEqual(result.reads, ["city", "asn"]);
  assert.equal(result.policy.isp, null);
  assert.equal(result.full.isp, "Synthetic ISP");
  for (const field of ["country", "province", "city", "lng", "lat", "source"]) assert.equal(result.policy[field], result.full[field]);
});

test("Country is loaded only when City lacks country and IPv6 keeps the same result", () => {
  const result = probe(`
    replies.city.country=undefined;
    const a=geo.resolveSituationGeo({ip:'2001:4860:4860::8888',includeIsp:false});
    const b=geo.resolveSituationGeo({ip:'9.9.9.9',includeIsp:false});
    console.log(JSON.stringify({a,b,reads}));`);
  assert.deepEqual(result.reads, ["city", "country"]);
  assert.equal(result.a.country, "中国");
  assert.deepEqual(result.a, result.b);
});

test("local, configured CIDR, builtin CIDR and compatible header avoid all MMDBs", () => {
  const result = probe(`
    const rows=[geo.resolveSituationGeo({ip:'127.0.0.1'}),geo.resolveSituationGeo({ip:'192.0.2.5',headers:new Headers({'x-geo-province':'BJ'})}),geo.resolveSituationGeo({ip:'112.96.0.1'}),geo.resolveSituationGeo({ip:'9.9.9.9',headers:new Headers({'x-geo-province':'GD'})})];
    console.log(JSON.stringify({rows,reads}));`);
  assert.deepEqual(result.reads, []);
  assert.deepEqual(result.rows.map((row: {source: string}) => row.source), ["local", "cidr_map", "builtin_cidr", "header"]);
  assert.equal(result.rows[1].province, "广东省");
});

test("missing and corrupt readers are cached as null until process restart", () => {
  const result = probe(`
    fs.unlinkSync(path.join(directory,'GeoLite2-City.mmdb'));write('country','broken');
    fs.unlinkSync(path.join(directory,'GeoLite2-ASN.mmdb'));
    const a=geo.resolveSituationGeo({ip:'9.9.9.9'});
    write('city');write('country');write('asn');
    const b=geo.resolveSituationGeo({ip:'9.9.9.9'});
    console.log(JSON.stringify({a,b,reads}));`);
  assert.deepEqual(result.reads, ["broken"]);
  assert.equal(result.a.source, "unknown");
  assert.deepEqual(result.a, result.b);
});

test("current mapping hydration skips MMDB readers entirely", () => {
  const result = probe(`
    const mapping={country:'中国',province:'广东省',city:'广州',isp:null,lng:113,lat:23,source:'persisted'};
    const snapshot=geo.hydrateSituationGeoSnapshot({ip:'9.9.9.9',mapping});
    console.log(JSON.stringify({snapshot,reads}));`);
  assert.deepEqual(result.reads, []);
  assert.equal(result.snapshot.city, "广州");
});

test("trusted deployment ignores geo headers and historical enrichment still supplies ISP", () => {
  const result = probe(`
    process.env.WEB_TRUSTED_ORIGIN='http://127.0.0.1:3000';
    const policy=geo.resolveSituationGeo({ip:'9.9.9.9',headers:new Headers({'x-geo-province':'BJ'}),includeIsp:false});
    const snapshot=geo.hydrateSituationGeoSnapshot({ip:'9.9.9.9',country:'中国',province:'广东省'});
    console.log(JSON.stringify({policy,snapshot,reads}));`);
  assert.equal(result.policy.province, "广东省");
  assert.equal(result.snapshot.isp, "Synthetic ISP");
  assert.equal(result.snapshot.source, "persisted");
  assert.deepEqual(result.reads, ["city", "asn"]);
});
