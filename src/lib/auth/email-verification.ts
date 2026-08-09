import { createHmac, randomInt } from "node:crypto";

const SIGNUP_EMAIL_CODE_IDENTIFIER_PREFIX = "signup-email-code";
const DEFAULT_SIGNUP_EMAIL_CODE_EXPIRE_MINUTES = 10;
const DEFAULT_SIGNUP_EMAIL_CODE_DAILY_LIMIT = 5;
const MIN_EMAIL_CODE_HASH_SECRET_LENGTH = 32;
const DEVELOPMENT_EMAIL_CODE_HASH_SECRET =
  "competition-qa-platform-email-code-development-only";

function resolveEmailCodeHashSecret() {
  const secret =
    process.env.EMAIL_CODE_HASH_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim();

  if (secret && secret.length >= MIN_EMAIL_CODE_HASH_SECRET_LENGTH) {
    return secret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "EMAIL_CODE_HASH_SECRET 或 AUTH_SECRET 未配置，或长度不足 32。",
    );
  }

  return DEVELOPMENT_EMAIL_CODE_HASH_SECRET;
}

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
  return buildEmailVerificationCodeIdentifier(
    SIGNUP_EMAIL_CODE_IDENTIFIER_PREFIX,
    email,
  );
}

export function buildEmailVerificationCodeIdentifier(
  prefix: string,
  email: string,
) {
  const normalizedEmail = email.trim().toLowerCase();
  return `${prefix}:${normalizedEmail}`;
}

export function hashSignupEmailCode(rawCode: string) {
  return hashEmailVerificationCode(rawCode);
}

export function hashEmailVerificationCode(rawCode: string) {
  return createHmac("sha256", resolveEmailCodeHashSecret())
    .update(rawCode)
    .digest("hex");
}

export function createSignupEmailCode() {
  const expireMinutes = resolveSignupEmailCodeExpireMinutes();
  return createEmailVerificationCode(expireMinutes);
}

export function createEmailVerificationCode(expireMinutes: number) {
  const rawCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const tokenHash = hashEmailVerificationCode(rawCode);
  const expiresAt = new Date(Date.now() + expireMinutes * 60 * 1000);

  return {
    rawCode,
    tokenHash,
    expiresAt,
    expireMinutes,
  };
}
