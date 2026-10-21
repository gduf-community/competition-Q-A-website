import { validateApiRuntimeEnv } from "./api-runtime-env.mjs";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Migrations belong to the single release runner, never a replica's startup.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "build/api/.next/standalone/build/api/server.js");
if (!fs.existsSync(server)) throw new Error("Build the API with pnpm build before starting it.");
validateApiRuntimeEnv();
const child = spawn(process.execPath, [server], { stdio: "inherit", windowsHide: true, env: { ...process.env, NODE_ENV: "production", APP_DATA_MODE: "database", HOSTNAME: process.env.API_HOSTNAME || "127.0.0.1", PORT: process.env.API_PORT || "3001" } });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
