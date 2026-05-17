const rateLimitStore = new Map<string, { count: number; windowStart: number }>();
const MAX_RATE_LIMIT_KEYS = 20_000;

export class RateLimitExceededError extends Error {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "RateLimitExceededError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function cleanupRateLimitStore(now: number, windowMs: number) {
  if (rateLimitStore.size <= MAX_RATE_LIMIT_KEYS) {
    return;
  }

  for (const [key, entry] of rateLimitStore.entries()) {
    if (now - entry.windowStart > windowMs * 2) {
      rateLimitStore.delete(key);
    }
  }
}

interface EnforceRateLimitInput {
  namespace: string;
  key: string;
  limit: number;
  windowMs: number;
  message?: string;
}

export function enforceRateLimit(input: EnforceRateLimitInput) {
  const now = Date.now();
  cleanupRateLimitStore(now, input.windowMs);

  const namespace = input.namespace.trim();
  const key = input.key.trim();
  const compositeKey = `${namespace}:${key}`;
  const existing = rateLimitStore.get(compositeKey);

  if (!existing || now - existing.windowStart >= input.windowMs) {
    rateLimitStore.set(compositeKey, { count: 1, windowStart: now });
    return;
  }

  if (existing.count >= input.limit) {
    const retryAfterMs = Math.max(1, input.windowMs - (now - existing.windowStart));
    throw new RateLimitExceededError(
      input.message ?? "请求过于频繁，请稍后重试。",
      Math.ceil(retryAfterMs / 1000),
    );
  }

  existing.count += 1;
  rateLimitStore.set(compositeKey, existing);
}

export function resolveRateLimitClientKey(
  request: Request,
  userId?: string | null,
) {
  if (userId) {
    return `user:${userId}`;
  }

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const ip = forwardedFor
      .split(",")
      .map((item) => item.trim())
      .find(Boolean);
    if (ip) {
      return `ip:${ip}`;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return `ip:${realIp}`;
  }

  return "ip:unknown";
}
