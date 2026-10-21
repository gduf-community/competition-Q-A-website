import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { validateApiRuntimeEnv } from "./api-runtime-env.mjs";
validateApiRuntimeEnv();
if (process.version !== "v22.23.3") throw new Error("Runtime requires Node.js 22.23.3.");
const root = path.dirname(fileURLToPath(import.meta.url));
// Loopback only. Reverse proxy / service isolation remains an explicit host-side operation.
const child = spawn(process.execPath, [path.join(root, "build/api/server.js")], {
  cwd: root, stdio: "inherit", env: { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: process.env.ECS_PORT || "13001" },
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("error", () => { console.error("Failed to start api runtime"); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
