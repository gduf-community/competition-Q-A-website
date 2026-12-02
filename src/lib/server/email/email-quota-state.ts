const DEFAULT_COOLDOWN_MS = 600_000;
const KEY_PREFIX = "email:quota:exhausted:";
// A quota lookup is a best-effort cooldown optimization, never the critical path.
// Bound it so a stalled Redis request cannot eat the 30s confirmation budget.
const UPSTASH_TIMEOUT_MS = 1_000;
// After a transient Redis failure, stop hitting Upstash for a while (in-process
// fallback only), then retry so a recovered Redis is used again.
const UPSTASH_RETRY_MS = 60_000;

function resolveCooldownMs(): number {
  const raw = process.env.EMAIL_QUOTA_COOLDOWN_MS?.trim();
  const parsed = raw ? Number(raw) : DEFAULT_COOLDOWN_MS;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_COOLDOWN_MS;
}

class MemoryQuotaStore {
  private entries = new Map<string, number>();

  isExhausted(group: string): boolean {
    const until = this.entries.get(group);
    if (!until) return false;
    if (Date.now() >= until) {
      this.entries.delete(group);
      return false;
    }
    return true;
  }

  markExhausted(group: string, ttlMs: number): void {
    this.entries.set(group, Date.now() + ttlMs);
  }
}

class UpstashQuotaStore {
  constructor(
    private readonly restUrl: string,
    private readonly token: string,
  ) {}

  private async command(parts: Array<string | number>): Promise<unknown> {
    const response = await fetch(`${this.restUrl}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([parts]),
      cache: "no-store",
      signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Upstash email-quota HTTP ${response.status}`);
    }

    const body = (await response.json()) as Array<{ result?: unknown; error?: string }>;
    if (body[0]?.error) {
      throw new Error(`Upstash email-quota error: ${body[0].error}`);
    }
    return body[0]?.result;
  }

  async markExhausted(group: string, ttlMs: number): Promise<void> {
    await this.command([
      "SET", KEY_PREFIX + group, "1", "EX", Math.max(1, Math.floor(ttlMs / 1000)),
    ]);
  }

  async isExhausted(group: string): Promise<boolean> {
    return (await this.command(["GET", KEY_PREFIX + group])) === "1";
  }
}

class QuotaStateService {
  private memory = new MemoryQuotaStore();
  private upstash: UpstashQuotaStore | null = null;
  private upstashBrokenUntil = 0;
  private warnedFallback = false;

  private resolveUpstash(): UpstashQuotaStore | null {
    if (this.upstash) return this.upstash;
    const restUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (restUrl && token) {
      this.upstash = new UpstashQuotaStore(restUrl.replace(/\/+$/, ""), token);
    }
    return this.upstash;
  }

  private warnOnce(): void {
    if (this.warnedFallback) return;
    this.warnedFallback = true;
    console.warn("[email-quota] Upstash quota state unavailable; using in-process fallback.");
  }

  private upstashDisabled(): boolean {
    return Date.now() < this.upstashBrokenUntil;
  }

  private markUpstashBroken(): void {
    this.upstashBrokenUntil = Date.now() + UPSTASH_RETRY_MS;
    this.warnOnce();
  }

  async isExhausted(group: string): Promise<boolean> {
    if (this.memory.isExhausted(group)) return true;
    const upstash = this.resolveUpstash();
    if (!upstash) {
      this.warnOnce();
      return false;
    }
    if (this.upstashDisabled()) return false;
    try {
      return await upstash.isExhausted(group);
    } catch {
      this.markUpstashBroken();
      return false;
    }
  }

  async markExhausted(group: string): Promise<void> {
    const ttlMs = resolveCooldownMs();
    this.memory.markExhausted(group, ttlMs);
    const upstash = this.resolveUpstash();
    if (!upstash) {
      this.warnOnce();
      return;
    }
    if (this.upstashDisabled()) return;
    try {
      await upstash.markExhausted(group, ttlMs);
    } catch {
      this.markUpstashBroken();
    }
  }
}

let service: QuotaStateService | null = null;

export function getQuotaState(): QuotaStateService {
  if (!service) service = new QuotaStateService();
  return service;
}
