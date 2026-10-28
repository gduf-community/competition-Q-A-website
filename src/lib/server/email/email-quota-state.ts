const DEFAULT_COOLDOWN_MS = 600_000;
const KEY_PREFIX = "email:quota:exhausted:";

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
  private upstashBroken = false;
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

  async isExhausted(group: string): Promise<boolean> {
    if (this.memory.isExhausted(group)) return true;
    if (this.upstashBroken) return false;
    const upstash = this.resolveUpstash();
    if (!upstash) {
      this.warnOnce();
      return false;
    }
    try {
      return await upstash.isExhausted(group);
    } catch {
      this.upstashBroken = true;
      this.warnOnce();
      return false;
    }
  }

  async markExhausted(group: string): Promise<void> {
    const ttlMs = resolveCooldownMs();
    this.memory.markExhausted(group, ttlMs);
    if (this.upstashBroken) return;
    const upstash = this.resolveUpstash();
    if (!upstash) {
      this.warnOnce();
      return;
    }
    try {
      await upstash.markExhausted(group, ttlMs);
    } catch {
      this.upstashBroken = true;
      this.warnOnce();
    }
  }
}

let service: QuotaStateService | null = null;

export function getQuotaState(): QuotaStateService {
  if (!service) service = new QuotaStateService();
  return service;
}
