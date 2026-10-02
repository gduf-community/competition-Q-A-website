import type { NextConfig } from "next";
import { CACHE_HEADERS, getSecurityHeaders, PATH_CACHE_OVERRIDES, PRIVATE_API_PATHS, PRIVATE_NO_STORE_HEADERS, toConfigHeaders } from "./src/lib/security/header-policy";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    optimizePackageImports: ["lucide-react", "@radix-ui/react-icons", "framer-motion"],
  },
  turbopack: {},

  // Image optimization
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'ui.shadcn.com',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
      },
    ],
    qualities: [60, 70, 75, 80],
    minimumCacheTTL: 60 * 60 * 24 * 30,
    formats: ['image/webp', 'image/avif'],
  },

  // Headers for better security and performance
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: toConfigHeaders(getSecurityHeaders(process.env.NODE_ENV === "production")),
      },
      ...PRIVATE_API_PATHS.map(path => ({
        source: `${path}/:path*`,
        headers: toConfigHeaders(PRIVATE_NO_STORE_HEADERS),
      })),
      ...Object.entries(PATH_CACHE_OVERRIDES).map(([source, policy]) => ({
        source, headers: toConfigHeaders(CACHE_HEADERS[policy]),
      })),
    ];
  },

  // Redirects for better SEO
  async redirects() {
    return [
      {
        source: '/home',
        destination: '/dashboard',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
