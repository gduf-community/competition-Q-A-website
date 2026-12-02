import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { EmailPayload } from "./email-provider";
import { EmailMisconfiguredError } from "./email-channel";
import { EmailConfirmationUnconfirmedError } from "./zeabur-email";

const ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 25_000;

export type ResendQuotaKind = "daily" | "monthly";

export class EmailQuotaExceededError extends Error {
  readonly quotaKind: ResendQuotaKind;
  constructor(quotaKind: ResendQuotaKind) {
    super("Email quota exhausted");
    this.name = "EmailQuotaExceededError";
    this.quotaKind = quotaKind;
  }
}

// A plain 429 (rate limit) is not a daily/monthly quota exhaustion and never triggers a switch.
export class EmailRateLimitedError extends Error {
  constructor() {
    super("Email provider rate limited");
    this.name = "EmailRateLimitedError";
  }
}

export class EmailDefinitivelyRejectedError extends Error {
  constructor() {
    super("Email provider rejected request");
    this.name = "EmailDefinitivelyRejectedError";
  }
}

export interface ResendChannel {
  id: string;
  apiKey: string;
  from: string;
}

// Native HTTPS, one POST, no provider fallback or automatic paid upgrade.
// Channel config is explicit: never read a single ambient env var per send.
export async function sendResendEmail(
  payload: EmailPayload,
  channel: ResendChannel,
  confirmation?: { signal: AbortSignal },
  requestSignal?: AbortSignal,
) {
  const apiKey = channel.apiKey?.trim();
  const from = channel.from?.trim();
  if (!apiKey || !from) throw new EmailMisconfiguredError();
  const callerSignal = confirmation?.signal ?? requestSignal;
  callerSignal?.throwIfAborted();
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(callerSignal ? [callerSignal] : [])]);
  const headers = { Authorization: `Bearer ${apiKey}` };
  // Construction happens before dispatch, so configuration/serialization failures are not ambiguous sends.
  const body = JSON.stringify({ from, to: payload.to, subject: payload.subject, html: payload.html, text: payload.text });
  const idempotencyKey = randomUUID();
  signal.throwIfAborted();
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
      body, signal, redirect: "error", cache: "no-store",
    });
    // Definitive validation/auth/quota rejection. 408/409/5xx remain uncertain.
    if ([400, 401, 403, 404, 422, 429].includes(response.status)) {
      if (response.status === 429) {
        const rejection = await response.json().catch(() => null) as { name?: unknown } | null;
        if (rejection?.name === "daily_quota_exceeded") throw new EmailQuotaExceededError("daily");
        if (rejection?.name === "monthly_quota_exceeded") throw new EmailQuotaExceededError("monthly");
        throw new EmailRateLimitedError();
      }
      await response.body?.cancel();
      throw new EmailDefinitivelyRejectedError();
    }
    if (!response.ok) { await response.body?.cancel(); throw new EmailConfirmationUnconfirmedError(); }
    const receipt = await response.json() as { id?: unknown };
    signal.throwIfAborted();
    if (typeof receipt?.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(receipt.id)) {
      throw new EmailConfirmationUnconfirmedError();
    }
    // Reset-password historically acknowledges acceptance only, never inbox delivery.
    if (!confirmation) return { id: receipt.id };
    while (true) {
      await delay(1_000, undefined, { signal });
      const statusResponse = await fetch(`${ENDPOINT}/${encodeURIComponent(receipt.id)}`, {
        headers, signal, redirect: "error", cache: "no-store",
      });
      if (!statusResponse.ok) { await statusResponse.body?.cancel(); throw new EmailConfirmationUnconfirmedError(); }
      const result = await statusResponse.json() as { id?: unknown; last_event?: unknown };
      signal.throwIfAborted();
      if (result?.id !== receipt.id) throw new EmailConfirmationUnconfirmedError();
      // 'sent' is provider send confirmation, not recipient inbox delivery.
      if (result.last_event === "sent" || result.last_event === "delivered" || result.last_event === "opened" || result.last_event === "clicked") return { id: receipt.id };
      if (["bounced", "failed", "suppressed", "canceled", "complained"].includes(String(result.last_event))) throw new EmailDefinitivelyRejectedError();
      if (result.last_event !== "queued" && result.last_event !== "delivery_delayed") throw new EmailConfirmationUnconfirmedError();
    }
  } catch (error) {
    if (error instanceof EmailDefinitivelyRejectedError || error instanceof EmailRateLimitedError || error instanceof EmailQuotaExceededError || error instanceof EmailMisconfiguredError) throw error;
    // A lost response/abort may follow acceptance. Keep the existing hash and expiry, never resend here.
    // Never attach raw errors, provider bodies, addresses, or credentials to logged exceptions.
    throw new EmailConfirmationUnconfirmedError();
  }
}
