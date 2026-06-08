import { createHash, randomInt } from "node:crypto";

const SIGNUP_EMAIL_CODE_IDENTIFIER_PREFIX = "signup-email-code";
const DEFAULT_SIGNUP_EMAIL_CODE_EXPIRE_MINUTES = 10;
const DEFAULT_SIGNUP_EMAIL_CODE_DAILY_LIMIT = 5;

function parsePositiveInt(raw: string | undefined, fallback: number) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

export function resolveSignupEmailCodeExpireMinutes() {
  return parsePositiveInt(
    process.env.SIGNUP_EMAIL_CODE_EXPIRE_MINUTES,
    DEFAULT_SIGNUP_EMAIL_CODE_EXPIRE_MINUTES,
  );
}

export function resolveSignupEmailCodeDailyLimit() {
  return parsePositiveInt(
    process.env.SIGNUP_EMAIL_CODE_DAILY_LIMIT,
    DEFAULT_SIGNUP_EMAIL_CODE_DAILY_LIMIT,
  );
}

export function buildSignupEmailCodeIdentifier(email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return `${SIGNUP_EMAIL_CODE_IDENTIFIER_PREFIX}:${normalizedEmail}`;
}

export function hashSignupEmailCode(rawCode: string) {
  return createHash("sha256").update(rawCode).digest("hex");
}

export function createSignupEmailCode() {
  const expireMinutes = resolveSignupEmailCodeExpireMinutes();
  const rawCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const tokenHash = hashSignupEmailCode(rawCode);
  const expiresAt = new Date(Date.now() + expireMinutes * 60 * 1000);

  return {
    rawCode,
    tokenHash,
    expiresAt,
    expireMinutes,
  };
}
