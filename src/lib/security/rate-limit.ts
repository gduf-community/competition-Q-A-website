const inMemoryRateLimitStore = new Map<
  string,
  { count: number; windowStart: number }
>();
const MAX_RATE_LIMIT_KEYS = 20_000;
const isProduction = process.env.NODE_ENV === "production";

interface RateLimitIncrResult {
  count: number;
  resetAt: number;
}

export interface RateLimitStore {
  incr(key: string, windowMs: number): Promise<RateLimitIncrResult>;
  reset(key: string): Promise<void>;
  incrUntilBlocked?(entries: { key: string; windowMs: number; limit: number }[]): Promise<{ index: number; resetAt: number } | null>;
}

export class RateLimitExceededError extends Error {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = "RateLimitExceededError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class RateLimitConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitConfigurationError";
  }
}

class MapRateLimitStore implements RateLimitStore {
  private cleanup(now: number, windowMs: number) {
    if (inMemoryRateLimitStore.size <= MAX_RATE_LIMIT_KEYS) {
      return;
    }

    for (const [key, entry] of inMemoryRateLimitStore.entries()) {
      if (now - entry.windowStart > windowMs * 2) {
        inMemoryRateLimitStore.delete(key);
      }
    }
  }

  async incr(key: string, windowMs: number): Promise<RateLimitIncrResult> {
    const now = Date.now();
    this.cleanup(now, windowMs);

    const existing = inMemoryRateLimitStore.get(key);
    if (!existing || now - existing.windowStart >= windowMs) {
      inMemoryRateLimitStore.set(key, { count: 1, windowStart: now });
      return {
        count: 1,
        resetAt: now + windowMs,
      };
    }

    existing.count += 1;
    inMemoryRateLimitStore.set(key, existing);
    return {
      count: existing.count,
      resetAt: existing.windowStart + windowMs,
    };
  }

  async reset(key: string) {
    inMemoryRateLimitStore.delete(key);
  }
}

class UpstashRateLimitStore implements RateLimitStore {
  constructor(
    private readonly restUrl: string,
    private readonly token: string,
  ) {}

  private async pipeline(commands: Array<Array<string | number>>) {
    const response = await fetch(`${this.restUrl}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error(`Upstash rate-limit HTTP ${response.status}`);
    }

    const body = (await response.json()) as Array<{
      result?: unknown;
      error?: string;
    }>;
    for (const item of body) {
      if (item.error) {
        throw new Error(`Upstash rate-limit error: ${item.error}`);
      }
    }

    return body;
  }

  async incr(key: string, windowMs: number): Promise<RateLimitIncrResult> {
    const [incrResult, pttlResult] = await this.pipeline([
      ["INCR", key],
      ["PTTL", key],
    ]);

    const count = Number(incrResult?.result ?? 0);
    let ttlMs = Number(pttlResult?.result ?? -1);

    if (count === 1 || ttlMs <= 0) {
      await this.pipeline([["PEXPIRE", key, windowMs]]);
      ttlMs = windowMs;
    }

    if (!Number.isFinite(count) || count <= 0) {
      throw new Error("Invalid rate-limit counter from Upstash.");
    }

    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      ttlMs = windowMs;
    }

    return {
      count,
      resetAt: Date.now() + ttlMs,
    };
  }

  async reset(key: string) {
    await this.pipeline([["DEL", key]]);
  }

  async incrUntilBlocked(entries: { key: string; windowMs: number; limit: number }[]) {
    const script = `
      for i, key in ipairs(KEYS) do
        local count = redis.call('INCR', key)
        local ttl = redis.call('PTTL', key)
        if count == 1 or ttl <= 0 then
          ttl = tonumber(ARGV[i * 2 - 1])
          redis.call('PEXPIRE', key, ttl)
        end
        if count > tonumber(ARGV[i * 2]) then return {i, ttl} end
      end
      return {0, 0}`;
    const [reply] = await this.pipeline([["EVAL", script, entries.length,
      ...entries.map(entry => entry.key), ...entries.flatMap(entry => [entry.windowMs, entry.limit])]]);
    const result = reply?.result;
    if (!Array.isArray(result) || result.length !== 2 || !Number.isInteger(result[0]) ||
        result[0] < 0 || result[0] > entries.length || !Number.isFinite(result[1]) ||
        (result[0] > 0 && result[1] <= 0)) throw new Error("Invalid batch rate-limit reply.");
    return result[0] === 0 ? null : { index: result[0] - 1, resetAt: Date.now() + result[1] };
  }
}

let resolvedRateLimitStore: RateLimitStore | null = null;
let hasWarnedRateLimitFallback = false;

function resolveUpstashConfig() {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!restUrl || !token) {
    return null;
  }

  return {
    restUrl: restUrl.replace(/\/+$/, ""),
    token,
  };
}

function getRateLimitStore() {
  if (resolvedRateLimitStore) {
    return resolvedRateLimitStore;
  }

  const upstash = resolveUpstashConfig();
  if (upstash) {
    resolvedRateLimitStore = new UpstashRateLimitStore(
      upstash.restUrl,
      upstash.token,
    );
    return resolvedRateLimitStore;
  }

  if (isProduction && !hasWarnedRateLimitFallback) {
    hasWarnedRateLimitFallback = true;
    console.warn(
      "[rate-limit] Missing UPSTASH_REDIS_REST_URL/TOKEN in production; fallback to in-memory store.",
    );
  }

  resolvedRateLimitStore = new MapRateLimitStore();
  return resolvedRateLimitStore;
}

interface EnforceRateLimitInput {
  namespace: string;
  key: string;
  limit: number;
  windowMs: number;
  message?: string;
  requireDistributedInProduction?: boolean;
}

interface ResetRateLimitInput {
  namespace: string;
  key: string;
}

function buildRateLimitKey(namespace: string, key: string) {
  return `${namespace.trim()}:${key.trim()}`;
}

export async function enforceRateLimit(input: EnforceRateLimitInput) {
  if (
    isProduction &&
    input.requireDistributedInProduction &&
    !resolveUpstashConfig()
  ) {
    throw new RateLimitConfigurationError(
      "Sensitive rate limit requires Upstash Redis in production.",
    );
  }

  const compositeKey = buildRateLimitKey(input.namespace, input.key);
  const store = getRateLimitStore();
  const { count, resetAt } = await store.incr(compositeKey, input.windowMs);

  if (count > input.limit) {
    const retryAfterMs = Math.max(1, resetAt - Date.now());
    throw new RateLimitExceededError(
      input.message ?? "请求过于频繁，请稍后重试。",
      Math.ceil(retryAfterMs / 1000),
    );
  }
}

export async function resetRateLimit(input: ResetRateLimitInput) {
  const store = getRateLimitStore();
  await store.reset(buildRateLimitKey(input.namespace, input.key));
}

/** Ordered dimensions share one atomic Redis operation; later counters stay untouched on rejection. */
export async function enforceRateLimits(inputs: EnforceRateLimitInput[]) {
  if (!inputs.length) return;
  if (isProduction && inputs.some(input => input.requireDistributedInProduction) && !resolveUpstashConfig()) {
    throw new RateLimitConfigurationError("Sensitive rate limit requires Upstash Redis in production.");
  }
  const store = getRateLimitStore();
  if (!store.incrUntilBlocked) {
    for (const input of inputs) await enforceRateLimit(input);
    return;
  }
  const blocked = await store.incrUntilBlocked(inputs.map(input => ({
    key: buildRateLimitKey(input.namespace, input.key), windowMs: input.windowMs, limit: input.limit,
  })));
  if (blocked) throw new RateLimitExceededError(inputs[blocked.index].message ?? "请求过于频繁，请稍后重试。",
    Math.ceil(Math.max(1, blocked.resetAt - Date.now()) / 1000));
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
