import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { test } from "node:test";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { probePublicIngress, summarizeNginx } from "../../scripts/audit-ingress.mjs";
import { prepareApi } from "../../scripts/build-api.mjs";

test("API staging retains every HTTP route and shared rule without Web or credentials", () => {
  const staged = prepareApi(process.cwd(), "api-test");
  const inventory = JSON.parse(fs.readFileSync(path.join(staged.output, "api-inputs.json"), "utf8"));
  assert.ok(inventory.routes.length > 90);
  assert.ok(inventory.modules.includes("src/server/services/application-service.ts"));
  assert.ok(inventory.modules.includes("src/lib/auth/auth.ts"));
  assert.ok(inventory.modules.includes("src/lib/db/client.ts"));
  assert.ok(inventory.modules.includes("src/instrumentation.ts"));
  assert.ok(inventory.modules.includes("src/lib/db/pool-metrics.ts"));
  assert.ok(inventory.routes.some(route => route.path === "/api/health"));
  assert.ok(inventory.routes.every(route => !/\/admin\/analytics\/(?:sql|schema)(?:\/|$)/.test(route.path)));
  assert.ok(inventory.modules.every(file => !/sql-console/.test(file)));
  assert.ok(inventory.modules.every(file => !file.startsWith("src/components/") && !file.startsWith("src/actions/")));
  assert.ok(!fs.existsSync(path.join(staged.output, ".env.local")));
  assert.ok(!fs.existsSync(path.join(staged.output, "src/app/page.tsx")));
  assert.ok(!fs.readFileSync(new URL("../../scripts/start-api.mjs", import.meta.url), "utf8").includes("apply-migration"));
  // Next staging must remove obsolete routes after a source deletion.
  fs.writeFileSync(path.join(staged.output, "stale-secret.txt"), "synthetic");
  prepareApi(process.cwd(), "api-test");
  assert.ok(!fs.existsSync(path.join(staged.output, "stale-secret.txt")));
});

test("API production staging refuses restored SQL routes and transitively imported console modules", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-api-sql-deny-"));
  const write = (name, text) => { const file=path.join(root,name); fs.mkdirSync(path.dirname(file),{recursive:true}); fs.writeFileSync(file,text); };
  try {
    for (const endpoint of ["schema", "sql/run", "sql/validate"]) {
      const route = "src/app/api/admin/analytics/" + endpoint + "/route.ts";
      write(route, "export const GET = () => null;");
      assert.throws(() => prepareApi(root), /SQL console is forbidden/);
      fs.unlinkSync(path.join(root,route));
    }
    write("src/app/api/example/route.ts", 'import "@/server/services/admin-sql-console"; export const GET = () => null;');
    write("src/proxy.ts", "export const proxy = () => null;");
    write("src/lib/security/header-policy.ts", "export const value = 1;");
    write("src/server/services/admin-sql-console.ts", 'export * from "./sql-console-query";');
    write("src/server/services/sql-console-query.ts", "export const query = () => null;");
    assert.throws(() => prepareApi(root), /SQL console is forbidden/);
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-api-sql-deny-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("API staging rejects imports from another runtime or artifact", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "competition-api-boundary-"));
  try {
    fs.mkdirSync(path.join(root, "src/app/api/example"), { recursive: true });
    fs.mkdirSync(path.join(root, "web"));
    fs.writeFileSync(path.join(root, "web/value.ts"), "export const value = 1;");
    fs.writeFileSync(path.join(root, "src/app/api/example/route.ts"), 'import { value } from "../../../../web/value"; export const GET = () => value;');
    assert.throws(() => prepareApi(root), /Dependency outside API source/);
  } finally {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("competition-api-boundary-")) throw new Error("Unexpected fixture cleanup target");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("asset browser verification rejects missing or non-disposable configuration before starting services", () => {
  const env = { ...process.env, TEST_WEB_DIRECTORY: process.cwd(), TEST_BROWSER_EXECUTABLE: process.execPath };
  for (const database of ["", "postgresql://synthetic:do-not-print@example.invalid/remote_test", "postgresql://postgres@127.0.0.1/production", "postgresql://postgres@127.0.0.1/local_test?options=unsafe"]) {
    const result = spawnSync(process.execPath, ["scripts/verify-asset-cache-browser.mjs"], {
      env: { ...env, TEST_DATABASE_URL: database }, encoding: "utf8", windowsHide: true,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /explicit loopback/);
    assert.doesNotMatch(result.stderr, /do-not-print|example.invalid/);
  }
});

test("ingress probe discovers static types, compares decoded bytes and omits credentials and page content", async () => {
  const html = '<p>synthetic-person-secret</p><script src="/_next/static/chunks/hash.js"></script><link href="/_next/static/css/hash.css"><link href="/_next/static/media/hash.woff2">';
  const content = { "/": html, "/_next/static/chunks/hash.js": "console.log('fixture');".repeat(80), "/_next/static/css/hash.css": "body{color:blue}".repeat(80), "/_next/static/media/hash.woff2": "synthetic-font" };
  let connections = 0;
  const server = createServer((request, response) => {
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.authorization, undefined);
    if (!(request.url in content)) { response.writeHead(404); response.end(); return; }
    const font = request.url.endsWith(".woff2"), compressed = !font && request.headers["accept-encoding"] !== "identity";
    response.writeHead(font ? 503 : 200, { "content-type": font ? "font/woff2" : request.url === "/" ? "text/html" : "text/plain", ...(compressed ? { "content-encoding": "gzip" } : {}),
      "set-cookie": "session=synthetic-cookie-secret", "x-debug": "synthetic-header-secret", "server-timing": 'api;dur=2, query;dur=3;desc="synthetic-timing-secret", unknown;dur=9', "vary": "Accept-Encoding" });
    response.end(compressed ? gzipSync(content[request.url]) : content[request.url]);
  });
  server.on("connection", () => { connections++; });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const report = await probePublicIngress({ origin: `http://127.0.0.1:${server.address().port}`, samples: 1 });
    assert.equal(report.targets.length, 4);
    assert.equal(report.rows.length, 10);
    for (const category of ["html", "fingerprinted-js-candidate", "fingerprinted-css-candidate"]) {
      const rows = report.rows.filter(row => row.category === category && row.sample !== "discovery");
      assert.equal(rows.length, 2);
      assert.equal(rows[0].decodedSha256, rows[1].decodedSha256);
      assert.ok(rows[1].encodedBodyBytes < rows[1].decodedBodyBytes);
      assert.deepEqual(rows[0].headers.serverTiming, { api: 2 });
      assert.equal(rows[0].failure, null);
    }
    assert.ok(report.rows.filter(row => row.category === "font-candidate").every(row => row.status === 503 && !row.headers["content-encoding"]));
    assert.equal(connections, 1);
    assert.ok(report.rows.slice(1).every(row => row.reusedConnection));
    assert.doesNotMatch(JSON.stringify(report), /synthetic-(person|cookie|header|timing)-secret|set-cookie/);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test("ingress probe retains body and decode failures and never follows redirects", async () => {
  let followed = 0, oversized = false;
  const server = createServer((request, response) => {
    if (request.url === "/_next/static/ingress-audit-missing.css") { response.writeHead(404); response.end(); return; }
    if (request.url !== "/") { followed++; response.end("unexpected"); return; }
    if (oversized) { response.end(Buffer.alloc(4 * 1024 * 1024 + 1)); return; }
    if (request.headers["accept-encoding"] === "identity") { response.writeHead(302, { location: "/do-not-follow" }); response.end(); }
    else { response.writeHead(200, { "content-encoding": "gzip" }); response.end(gzipSync(Buffer.alloc(4 * 1024 * 1024 + 1))); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const report = await probePublicIngress({ origin: `http://127.0.0.1:${server.address().port}`, samples: 1 });
    assert.equal(report.rows.length, 4);
    assert.equal(report.rows[0].status, 302);
    assert.equal(report.rows[2].failure, "decode-failed");
    assert.equal(report.rows[2].decodedSha256, null);
    assert.equal(followed, 0);
    oversized = true;
    const bounded = await probePublicIngress({ origin: `http://127.0.0.1:${server.address().port}`, samples: 1 });
    assert.ok(bounded.rows.slice(0, 3).every(row => row.failure === "body-limit" && row.decodedSha256 === null));
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test("ingress audit rejects credentials, invalid budgets and unsupported origins before I/O", async () => {
  for (const options of [{ origin: "https://synthetic:do-not-print@example.invalid" }, { origin: "http://example.invalid" }, { origin: "file:///etc/passwd" }, { origin: "https://example.invalid/?secret=do-not-print" }, { samples: 6 }, { samples: 0 }, { samples: NaN }]) {
    await assert.rejects(probePublicIngress(options), /credential-free/);
  }
  const result = spawnSync(process.execPath, ["scripts/audit-ingress.mjs", "--public", "--origin", "https://synthetic:do-not-print@example.invalid"], { encoding: "utf8", windowsHide: true });
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr, /do-not-print|example.invalid/);
});

test("nginx inventory preserves only selected directive metadata and omits configuration secrets", () => {
  const report = summarizeNginx(`# configuration file /etc/nginx/private.conf:
http {
  gzip on;
  gzip_types text/html application/json;
  proxy_http_version 1.1;
  proxy_set_header Authorization "Bearer synthetic-proxy-secret";
  ssl_certificate_key /private/synthetic-key-secret;
  proxy_cache_key "$host$uri-synthetic-cache-secret";
  add_header X-Content-Type-Options "synthetic-header-secret" always;
}`, "nginx version: nginx/1.28.0\nbuilt with OpenSSL 3.0.15\nrunning with OpenSSL 3.0.16\nconfigure arguments: --with-http_v2_module --with-http_ssl_module --conf-path=/synthetic-path-secret");
  assert.equal(report.nginxVersion, "nginx/1.28.0");
  assert.deepEqual(report.files, ["private.conf"]);
  assert.ok(report.moduleFlags.includes("--with-http_v2_module"));
  assert.ok(report.directives.some(item => item.name === "gzip" && item.value === "on"));
  assert.ok(report.headerDeclarations.some(item => item.name === "X-Content-Type-Options" && item.always));
  assert.doesNotMatch(JSON.stringify(report), /synthetic-.*secret|Bearer|Authorization|ssl_certificate_key/);
});

test("asset resource profiler refuses unknown options, remote fixtures and credential URLs before I/O", () => {
  for (const args of [["--unknown"], ["--baseline-directory", "relative"], ["--worker", process.cwd(), "https://example.invalid", "2"], ["--worker", process.cwd(), "http://synthetic:do-not-print@127.0.0.1", "2"], ["--worker", process.cwd(), "http://127.0.0.1", "1000000"]]) {
    const result = spawnSync(process.execPath, ["scripts/asset-read-performance.mjs", ...args], { encoding: "utf8", windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /finite loopback fixtures/);
    assert.doesNotMatch(result.stderr, /do-not-print|example.invalid/);
  }
});

test("public-read performance fixture refuses unknown and unbounded inputs before connecting", () => {
  for (const args of [["--unknown"], ["--awards", "999999"], ["--distribution", "invalid"], ["--concurrency", "1000"], ["--requests", "1000000"], ["--requests", "5", "--concurrency", "20"], ["--page", "https://example.invalid"], ["--awards", "10", "--awards", "50"]]) {
    const result = spawnSync(process.execPath, ["scripts/homepage-performance.mjs", ...args], { env: { ...process.env, TEST_DATABASE_URL: "postgresql://synthetic:do-not-print@example.invalid/remote_test" }, encoding: "utf8", windowsHide: true });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /measurement option|finite public-read fixture/);
    assert.doesNotMatch(result.stderr, /do-not-print/);
  }
});

test("frozen Web measurement refuses missing source binding and a changed runtime archive before DB access", () => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),"public-read-frozen-"));
  try {
    fs.writeFileSync(path.join(directory,"runtime-manifest.json"),JSON.stringify({unit:"web",repository:"gduf-community/ai-data-competitions-ui",sha:"0".repeat(40),server:"server.js",payloadSha256:"0".repeat(64)}));
    fs.writeFileSync(path.join(directory,"runtime.tar.gz"),"synthetic changed archive");
    for(const extra of [[],["--web-source",process.cwd()]]) {
      const result=spawnSync(process.execPath,["scripts/homepage-performance.mjs","--label","frozen-reject-test","--web-directory",directory,...extra],{env:{...process.env,TEST_DATABASE_URL:"postgresql://postgres@127.0.0.1:1/disposable_test"},encoding:"utf8",windowsHide:true});
      assert.notEqual(result.status,0);assert.match(result.stderr,/frozen Web runtime/i);assert.doesNotMatch(result.stderr,/ECONNREFUSED/);
    }
  } finally {
    assert.equal(path.dirname(path.resolve(directory)),path.resolve(os.tmpdir()));assert.ok(path.basename(directory).startsWith("public-read-frozen-"));fs.rmSync(directory,{recursive:true,force:true});
  }
});
