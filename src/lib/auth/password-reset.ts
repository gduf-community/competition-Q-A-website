import { createHash, randomBytes } from "node:crypto";

const DEFAULT_TOKEN_EXPIRE_MINUTES = 30;
const DEFAULT_DAILY_LIMIT = 5;
const DEFAULT_DAILY_LIMIT_TIMEZONE = "Asia/Shanghai";
const PASSWORD_RESET_IDENTIFIER_PREFIX = "password-reset";

function parsePositiveInt(raw: string | undefined, fallback: number) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

export function resolvePasswordResetTokenExpireMinutes() {
  return parsePositiveInt(
    process.env.PASSWORD_RESET_TOKEN_EXPIRE_MINUTES,
    DEFAULT_TOKEN_EXPIRE_MINUTES,
  );
}

export function resolveForgotPasswordDailyLimit() {
  return parsePositiveInt(
    process.env.FORGOT_PASSWORD_DAILY_LIMIT,
    DEFAULT_DAILY_LIMIT,
  );
}

export function resolveForgotPasswordDailyLimitTimezone() {
  const value = process.env.FORGOT_PASSWORD_DAILY_LIMIT_TIMEZONE?.trim();
  return value || DEFAULT_DAILY_LIMIT_TIMEZONE;
}

export function resolveDayKeyInTimezone(date: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function buildPasswordResetIdentifier(email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return `${PASSWORD_RESET_IDENTIFIER_PREFIX}:${normalizedEmail}`;
}

export function hashPasswordResetToken(rawToken: string) {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function createPasswordResetToken() {
  const expireMinutes = resolvePasswordResetTokenExpireMinutes();
  const rawToken = randomBytes(32).toString("hex");
  const tokenHash = hashPasswordResetToken(rawToken);
  const expiresAt = new Date(Date.now() + expireMinutes * 60 * 1000);

  return {
    rawToken,
    tokenHash,
    expiresAt,
    expireMinutes,
  };
}
