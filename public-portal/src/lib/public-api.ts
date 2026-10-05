import type { HomepagePortalData } from "@/lib/contracts/portal";
import type { PublicPortalEnvelope } from "@/lib/contracts/public-portal";

export function businessOrigin() {
  const value = process.env.NEXT_PUBLIC_BUSINESS_ORIGIN ?? "https://business.example.invalid";
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) throw new Error("Invalid business origin");
  return url.origin;
}

export async function readPublic<T>(resource: string): Promise<{ data: T } | { error: "unavailable" | "not-found" }> {
  if (process.env.PORTAL_SYNTHETIC_PREVIEW === "true") {
    const home: HomepagePortalData = { featuredCompetitions: [], awardShowcaseEntries: [], hallOfFameEntries: [] };
    return resource === "home" ? { data: home as T } : { error: "not-found" };
  }
  try {
    const origin = process.env.PORTAL_PUBLIC_API_ORIGIN;
    if (!origin) return { error: "unavailable" };
    const url = new URL(origin);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))) return { error: "unavailable" };
    const response = await fetch(new URL("/api/portal/" + resource, url), {
      cache: "no-store", credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (response.status === 404) return { error: "not-found" };
    if (!response.ok || response.headers.has("set-cookie")) return { error: "unavailable" };
    const envelope = await response.json() as PublicPortalEnvelope<T>;
    if (envelope.version !== 1 || envelope.locale !== "zh-CN" || !/^(?:[a-f0-9]{32}|demo)$/.test(envelope.generation) || !envelope.data) return { error: "unavailable" };
    if (resource === "home" && !["featuredCompetitions", "awardShowcaseEntries", "hallOfFameEntries"].every(key => Array.isArray((envelope.data as Record<string, unknown>)[key]))) return { error: "unavailable" };
    return { data: envelope.data };
  } catch { return { error: "unavailable" }; }
}
