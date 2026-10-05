import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

test("independent production portal runs without private secrets; failure and empty data differ", { timeout: 60_000 }, async () => {
  for (const preview of [false, true]) {
    const port = preview ? 55448 : 55447;
    const child = spawn(process.execPath, [path.resolve("public-portal/node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)], {
      cwd: path.resolve("public-portal"), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      // Explicit allowlist. No inherited .env, auth, SQL, storage or deployment identity.
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP,
        NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", PORTAL_SYNTHETIC_PREVIEW: String(preview) },
    });
    let output = "";
    child.stdout?.on("data", chunk => { output += String(chunk); }); child.stderr?.on("data", chunk => { output += String(chunk); });
    try {
      for (let i=0;i<200 && !output.includes("Ready");i++) { if(child.exitCode !== null) throw new Error(output); await delay(50); }
      assert.match(output, /Ready/);
      const response = await fetch("http://127.0.0.1:" + port, { headers: { Cookie: "synthetic-user=private", Authorization: "Bearer synthetic-private" } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("set-cookie"), null);
      const html = await response.text();
      assert.match(html, preview ? /当前暂无重点赛事/ : /公开内容暂时不可用/);
      assert.doesNotMatch(html, /synthetic-user|synthetic-private|type="password"/);
      assert.match(html, /https:\/\/business\.example\.invalid\/sign-in/);
      if (preview) assert.doesNotMatch(html, /公开内容暂时不可用/);
    } finally {
      if (child.exitCode === null) {
        if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else child.kill("SIGTERM");
        await Promise.race([new Promise<void>(resolve => child.once("exit", () => resolve())), delay(3000)]);
      }
    }
  }
});
