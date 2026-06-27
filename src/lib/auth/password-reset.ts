import {
  buildEmailVerificationCodeIdentifier,
  createEmailVerificationCode,
  hashEmailVerificationCode,
} from "@/lib/auth/email-verification";

const DEFAULT_CODE_EXPIRE_MINUTES = 10;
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

export function resolvePasswordResetCodeExpireMinutes() {
  const explicitValue = process.env.PASSWORD_RESET_CODE_EXPIRE_MINUTES;
  if (explicitValue?.trim()) {
    return parsePositiveInt(explicitValue, DEFAULT_CODE_EXPIRE_MINUTES);
  }

  return parsePositiveInt(
    process.env.PASSWORD_RESET_TOKEN_EXPIRE_MINUTES,
    DEFAULT_CODE_EXPIRE_MINUTES,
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
  return buildEmailVerificationCodeIdentifier(
    PASSWORD_RESET_IDENTIFIER_PREFIX,
    email,
  );
}

export function hashPasswordResetCode(rawCode: string) {
  return hashEmailVerificationCode(rawCode);
}

export function createPasswordResetCode() {
  return createEmailVerificationCode(resolvePasswordResetCodeExpireMinutes());
}
