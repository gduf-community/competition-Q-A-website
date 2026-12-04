import type { NextConfig } from "next";
import { CACHE_HEADERS, getSecurityHeaders, PATH_CACHE_OVERRIDES, PRIVATE_API_PATHS, PRIVATE_NO_STORE_HEADERS, toConfigHeaders } from "./src/lib/security/header-policy";

const nextConfig: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  output: "standalone",
  serverExternalPackages: ["xlsx"], // bounded worker parser resolves the packaged dependency at runtime
  async headers() {
    return [
      { source: "/(.*)", headers: toConfigHeaders(getSecurityHeaders(process.env.NODE_ENV === "production")) },
      ...PRIVATE_API_PATHS.map(route => ({ source: route + "/:path*", headers: toConfigHeaders(PRIVATE_NO_STORE_HEADERS) })),
      ...Object.entries(PATH_CACHE_OVERRIDES).map(([source, policy]) => ({ source, headers: toConfigHeaders(CACHE_HEADERS[policy]) })),
      { source: "/api/health", headers: toConfigHeaders(CACHE_HEADERS.privateNoStore) },
    ];
  },
};
export default nextConfig;
