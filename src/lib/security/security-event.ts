import { createHash } from "node:crypto";

import {
  emitSecurityEvent,
  type SecurityEventInput,
} from "@/server/repositories/security-repository";

function sanitizeIp(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : null;
}

export function resolveClientIp(request: Request) {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const ip = forwardedFor
      .split(",")
      .map((item) => item.trim())
      .find(Boolean);
    if (ip) {
      return sanitizeIp(ip);
    }
  }

  const realIp = request.headers.get("x-real-ip");
  if (realIp) {
    return sanitizeIp(realIp);
  }

  return null;
}

export function hashSecurityIdentifier(input: string) {
  return `sha256:${createHash("sha256").update(input).digest("hex")}`;
}

export async function safeEmitSecurityEvent(input: SecurityEventInput) {
  try {
    await emitSecurityEvent(input);
  } catch (error) {
    console.error("[security-event] write failed:", error);
  }
}

export async function safeEmitSecurityEventFromRequest(
  request: Request,
  input: Omit<
    SecurityEventInput,
    "ip" | "method" | "path" | "userAgent" | "origin" | "referer" | "requestId"
  >,
) {
  const path = new URL(request.url).pathname;
  await safeEmitSecurityEvent({
    ...input,
    ip: resolveClientIp(request),
    method: request.method,
    path,
    userAgent: request.headers.get("user-agent"),
    origin: request.headers.get("origin"),
    referer: request.headers.get("referer"),
    requestId: request.headers.get("x-request-id"),
  });
}
