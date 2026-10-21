export { transportGuard as proxy } from "@/lib/security/transport-guard";
export const config = { matcher: ["/api", "/api/((?!uploads/?$).*)"] };
