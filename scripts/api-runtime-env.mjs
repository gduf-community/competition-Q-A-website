export function validateApiRuntimeEnv() {
  if (!/^[a-f0-9]{64}$/.test(process.env.API_SERVICE_TOKEN ?? "")) throw new Error("The API runtime requires a 256-bit API_SERVICE_TOKEN (64 lowercase hex characters).");
  if (process.env.APP_DATA_MODE && process.env.APP_DATA_MODE !== "database") throw new Error("The API runtime requires database mode.");
  if (!process.env.AUTH_SECRET || process.env.AUTH_SECRET.trim().length < 32) throw new Error("The API runtime requires AUTH_SECRET of at least 32 characters.");
  if (!process.env.DATABASE_URL && !["PGHOST", "PGPORT", "PGDATABASE", "PGUSER"].every(key => process.env[key])) throw new Error("The API runtime requires database configuration.");
  const web = new URL(process.env.WEB_TRUSTED_ORIGIN || "invalid");
  if (!["https:", "http:"].includes(web.protocol) || web.username || web.password || web.pathname !== "/" || web.search || web.hash) throw new Error("The API runtime requires one canonical WEB_TRUSTED_ORIGIN.");
  for (const name of ["AUTH_URL", "NEXT_PUBLIC_APP_URL"]) if (process.env[name] !== web.origin) throw new Error(name + " must equal WEB_TRUSTED_ORIGIN for callbacks and CSRF.");
}
