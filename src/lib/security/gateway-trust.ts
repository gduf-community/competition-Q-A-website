import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/** Disabled until a controlled gateway is configured. Ingress secret is server-only. */
export function applyTrustedGatewayHeaders(headers: Headers) {
  const secret = process.env.TRUSTED_GATEWAY_TOKEN;
  if (!secret) return true;
  const token = headers.get("x-gateway-token") ?? "";
  const expected = Buffer.from(secret), actual = Buffer.from(token);
  const ip = headers.get("x-gateway-client-ip") ?? "";
  const host = headers.get("x-forwarded-host") ?? "";
  let origins: URL[];
  try { origins = [process.env.GATEWAY_PUBLIC_ORIGIN, process.env.NEXT_PUBLIC_APP_URL].filter(Boolean).map(value => new URL(value!)); }
  catch { return false; }
  if (secret.length < 32 || expected.length !== actual.length || !timingSafeEqual(expected, actual) ||
      !isIP(ip) || !origins.some(origin => origin.host === host && headers.get("x-forwarded-proto") === origin.protocol.slice(0,-1))) return false;
  for (const name of [...headers.keys()]) {
    if (/^(forwarded|cf-|true-client-ip|x-client-ip|x-real-ip|x-geo-|x-region-|x-country-|x-city-|x-vercel-ip-|x-longitude|x-latitude)/i.test(name)) headers.delete(name);
  }
  headers.set("x-forwarded-for", ip);
  headers.delete("x-gateway-token"); headers.delete("x-gateway-client-ip");
  return true;
}
