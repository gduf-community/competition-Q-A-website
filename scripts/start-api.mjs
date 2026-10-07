import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// Migrations belong to the single release runner, never a replica's startup.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = path.join(root, "build/api/.next/standalone/build/api/server.js");
if (!fs.existsSync(server)) throw new Error("Build the API with pnpm build before starting it.");
if (!/^[a-f0-9]{64}$/.test(process.env.API_SERVICE_TOKEN ?? "")) throw new Error("The API runtime requires a 256-bit API_SERVICE_TOKEN (64 lowercase hex characters).");
if (process.env.APP_DATA_MODE && process.env.APP_DATA_MODE !== "database") throw new Error("The API runtime requires database mode.");
if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.trim().length < 32) throw new Error("The API runtime requires AUTH_SECRET of at least 32 characters.");
if (!process.env.DATABASE_URL && !["PGHOST", "PGPORT", "PGDATABASE", "PGUSER"].every(key => process.env[key])) throw new Error("The API runtime requires database configuration.");
const web = new URL(process.env.WEB_TRUSTED_ORIGIN || "invalid");
if (!["https:", "http:"].includes(web.protocol) || web.username || web.password || web.pathname !== "/" || web.search || web.hash) throw new Error("The API runtime requires one canonical WEB_TRUSTED_ORIGIN.");
for (const name of ["AUTH_URL", "NEXT_PUBLIC_APP_URL"]) if (process.env[name] !== web.origin) throw new Error(name + " must equal WEB_TRUSTED_ORIGIN for callbacks and CSRF.");
const child = spawn(process.execPath, [server], { stdio: "inherit", windowsHide: true, env: { ...process.env, NODE_ENV: "production", APP_DATA_MODE: "database", HOSTNAME: process.env.API_HOSTNAME || "127.0.0.1", PORT: process.env.API_PORT || "3001" } });
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => child.kill(signal));
child.on("error", error => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
