import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

test("anonymous demo homepage works with valid DB configuration and makes no DB connection", { timeout: 90_000 }, async t => {
  // Demo is intentionally development-only. Isolate dev output from production HTTP tests.
  const demoRoot=await mkdtemp(path.join(tmpdir(),'competition-demo-http-'));
  let databaseConnections = 0;
  const database = createServer(socket => { databaseConnections++; socket.destroy(); });
  let child: ChildProcess | undefined = undefined;
  t.after(async () => {
    if (child && child.exitCode === null) {
      const stopped = new Promise<void>(resolve => child!.once("exit", () => resolve()));
      // Stop only the process tree created by this test.
      if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 10_000 });
      else child.kill("SIGTERM");
      await Promise.race([stopped, delay(5000).then(() => { throw new Error("Demo test server did not stop"); })]);
    }
    if (database.listening) await new Promise<void>((resolve, reject) => database.close(error => error ? reject(error) : resolve()));
    if (path.dirname(path.resolve(demoRoot)) !== path.resolve(tmpdir()) || !path.basename(demoRoot).startsWith('competition-demo-http-')) throw new Error('Unexpected demo cleanup path');
    await rm(demoRoot,{recursive:true,force:true});
  });
  await new Promise<void>(resolve => database.listen(0, "127.0.0.1", resolve));
  const address = database.address();
  if (!address || typeof address === "string") throw new Error("Synthetic database endpoint did not start");
  const origin = "http://127.0.0.1:55441";
  for (const name of ['src','public','package.json','pnpm-lock.yaml','next.config.ts','tsconfig.json','postcss.config.mjs']) await cp(path.join(process.cwd(),name),path.join(demoRoot,name),{recursive:true});
  await symlink(path.join(process.cwd(),'node_modules'),path.join(demoRoot,'node_modules'),'junction');
  child = spawn(process.execPath, [path.join(demoRoot, "node_modules/next/dist/bin/next"), "dev", "--webpack", "--hostname", "127.0.0.1", "--port", "55441"], {
    cwd:demoRoot, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NODE_ENV: "development", APP_DATA_MODE: "demo", DATABASE_URL: `postgresql://synthetic:synthetic@127.0.0.1:${address.port}/demo_test`,
      AUTH_SECRET: "synthetic-demo-http-secret-32-characters", AUTH_URL: origin, NEXT_PUBLIC_APP_URL: origin, NEXT_TELEMETRY_DISABLED: "1",
      MVP_ALLOW_ENV_SESSION_FALLBACK: "false", UPSTASH_REDIS_REST_URL: "", UPSTASH_REDIS_REST_TOKEN: "" },
  });
  let output = "", spawnError: Error | undefined;
  child.on("error", error => { spawnError = error; });
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", data => { output = (output + String(data)).slice(-6000); });
  for (let attempt = 0; attempt < 200 && !output.includes("Ready"); attempt++) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null) throw new Error(`Demo server exited: ${output}`);
    await delay(100);
  }
  assert.ok(output.includes("Ready"), `Demo server did not start: ${output}`);
  const homepage = await fetch(origin, { signal: AbortSignal.timeout(60_000) });
  assert.equal(homepage.status, 200, output);
  assert.match(await homepage.text(), /href="\/sign-in"/);
  const session = await fetch(`${origin}/api/me/session`, { signal: AbortSignal.timeout(10_000) });
  assert.equal(session.status, 401);
  assert.equal(databaseConnections, 0, "Demo homepage/session must not connect to the configured database");
});
