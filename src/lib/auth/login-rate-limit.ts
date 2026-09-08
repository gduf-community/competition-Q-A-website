import { resetRateLimit } from "@/lib/security/rate-limit";
import { resolveClientIp } from "@/lib/security/security-event";

export async function clearLoginRateLimits(request: Request, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const ip = resolveClientIp(request) ?? "unknown";

  try {
    await Promise.all([
      resetRateLimit({
        namespace: "auth:login:ip-email",
        key: `${ip}:${normalizedEmail}`,
      }),
      resetRateLimit({
        namespace: "auth:login:email",
        key: normalizedEmail,
      }),
    ]);
  } catch (error) {
    console.error("[auth/rate-limit] failed to clear login counters:", error);
  }
}
