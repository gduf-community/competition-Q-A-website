import { NextResponse } from "next/server";

import type { SessionUser } from "@/lib/auth/session";
import { getSessionUser } from "@/lib/auth/session";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import {
  enforceRateLimit,
  RateLimitConfigurationError,
  type RateLimitExceededError,
  resolveRateLimitClientKey,
} from "@/lib/security/rate-limit";
import { resolveClientIp } from "@/lib/security/security-event";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { requiresCsrfProtection } from "@/lib/security/csrf-shared";
import { secureResponse } from "@/lib/security/response-headers";

interface ApiGuardRateLimitOption {
  namespace: string;
  limit: number;
  windowMs: number;
  message?: string;
  key?: string;
  requireDistributedInProduction?: boolean;
}

interface ApiGuardOptions {
  scope: string;
  auth?: boolean;
  requireCurrentAuthorization?: boolean;
  includeStudentNo?: boolean;
  redactErrorDetails?: boolean;
  rateLimit?: ApiGuardRateLimitOption;
  bypassOriginCheck?: (request: Request) => boolean;
  permission?: (sessionUser: SessionUser) => void | Promise<void>;
  onError?: (error: unknown) => Response | null | Promise<Response | null>;
}

interface ApiGuardContext {
  request: Request;
  sessionUser: SessionUser;
}

function isCsrfRejectedError(error: unknown) {
  return (
    error instanceof Error &&
    (error.message === "Invalid CSRF token" || error.message === "Invalid request origin")
  );
}

export function createCsrfErrorResponse(error: unknown) {
  if (!isCsrfRejectedError(error)) {
    return null;
  }

  const message =
    error instanceof Error && error.message === "Invalid CSRF token"
      ? "Invalid CSRF token."
      : "Invalid request origin.";

  return NextResponse.json({ message }, { status: 403 });
}

function isRateLimitExceededError(error: unknown): error is RateLimitExceededError {
  return (
    error instanceof Error &&
    error.name === "RateLimitExceededError" &&
    typeof (error as { retryAfterSeconds?: unknown }).retryAfterSeconds === "number"
  );
}

function isForbiddenError(error: unknown) {
  if (!(error instanceof Error)) return false;
  const message = error.message.toLowerCase();
  return message.includes("forbidden") || message.includes("unauthorized");
}

function requestContext(request: Request) {
  const path = new URL(request.url).pathname;
  return {
    method: request.method,
    path,
    ip: resolveClientIp(request),
    userAgent: request.headers.get("user-agent"),
  };
}

async function runApiGuard(
  request: Request,
  options: ApiGuardOptions,
  handler: (context: ApiGuardContext) => Promise<Response>,
) {
  const logApiError: typeof reportApiError = (error, context) => reportApiError(options.redactErrorDetails ? new Error("Sensitive request failed; details redacted.") : error, context);
  let sessionUser: SessionUser;
  try {
    sessionUser = await getSessionUser({
      requireCurrentAuthorization: options.requireCurrentAuthorization,
      includeStudentNo: options.includeStudentNo,
    });
  } catch (error) {
    await logApiError(error, { scope: options.scope, request, statusCode: 503 });
    return NextResponse.json({ message: "授权服务暂不可用，请稍后重试。" }, { status: 503 });
  }
  const contextMeta = requestContext(request);

  if (!options.bypassOriginCheck?.(request)) {
    try {
      assertSameOrigin(request);
    } catch (error) {
      const csrfResponse = createCsrfErrorResponse(error);

      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "security.csrf_rejected",
        targetType: "api",
        targetId: contextMeta.path,
        sourcePage: contextMeta.path,
        metadata: {
          scope: options.scope,
          ...contextMeta,
        },
      });

      return (
        csrfResponse ??
        NextResponse.json({ message: "Invalid request origin." }, { status: 403 })
      );
    }
  }

  if (options.auth && !sessionUser.id) {
    await reportEvent({
      userId: null,
      eventType: "security.auth_required",
      targetType: "api",
      targetId: contextMeta.path,
      sourcePage: contextMeta.path,
      metadata: {
        scope: options.scope,
        ...contextMeta,
      },
    });
    return NextResponse.json({ code: "AUTH_REQUIRED", message: "请先登录。" }, { status: 401 });
  }

  if (sessionUser.roles.includes("teacher_user") && requiresCsrfProtection(request.method)) {
    return NextResponse.json({ code: "FORBIDDEN", message: "教师账号仅可浏览公开内容。" }, { status: 403 });
  }

  if (options.rateLimit) {
    try {
      const key =
        options.rateLimit.key ??
        resolveRateLimitClientKey(request, sessionUser.id ?? undefined);
      await enforceRateLimit({
        namespace: options.rateLimit.namespace,
        key,
        limit: options.rateLimit.limit,
        windowMs: options.rateLimit.windowMs,
        message: options.rateLimit.message,
        requireDistributedInProduction:
          options.rateLimit.requireDistributedInProduction,
      });
    } catch (error) {
      if (isRateLimitExceededError(error)) {
        const retryAfterSeconds = (error as { retryAfterSeconds: number })
          .retryAfterSeconds;

        await reportEvent({
          userId: sessionUser.id ?? null,
          eventType: "security.rate_limited",
          targetType: "api",
          targetId: contextMeta.path,
          sourcePage: contextMeta.path,
          metadata: {
            scope: options.scope,
            ...contextMeta,
          },
        });

        return NextResponse.json(
          { code: "RATE_LIMITED", message: error.message },
          {
            status: 429,
            headers: { "Retry-After": String(retryAfterSeconds) },
          },
        );
      }

      if (error instanceof RateLimitConfigurationError) {
        await logApiError(error, {
          scope: options.scope,
          request,
          userId: sessionUser.id ?? null,
          statusCode: 503,
        });
        return NextResponse.json(
          { message: "安全限流服务暂不可用，请稍后重试。" },
          { status: 503 },
        );
      }

      await logApiError(error, {
        scope: options.scope,
        request,
        userId: sessionUser.id ?? null,
        statusCode: 500,
      });
      return NextResponse.json({ code: "INTERNAL_ERROR", message: "服务暂不可用，请稍后重试。" }, { status: 500 });
    }
  }

  if (options.permission) {
    try {
      await options.permission(sessionUser);
    } catch (error) {
      await reportEvent({
        userId: sessionUser.id ?? null,
        eventType: "security.permission_denied",
        targetType: "api",
        targetId: contextMeta.path,
        sourcePage: contextMeta.path,
        metadata: {
          scope: options.scope,
          ...contextMeta,
        },
      });

      if (isForbiddenError(error)) {
        return NextResponse.json({ code: "FORBIDDEN", message: "无权执行此操作。" }, { status: 403 });
      }
      return NextResponse.json({ code: "FORBIDDEN", message: "无权执行此操作。" }, { status: 403 });
    }
  }

  try {
    return await handler({ request, sessionUser });
  } catch (error) {
    const mapped = options.onError ? await options.onError(error) : null;
    if (mapped) {
      await logApiError(error, {
        scope: options.scope,
        request,
        userId: sessionUser.id ?? null,
        statusCode: mapped.status,
      });
      return mapped;
    }

    await logApiError(error, {
      scope: options.scope,
      request,
      userId: sessionUser.id ?? null,
      statusCode: 500,
    });
    return NextResponse.json({ message: "Internal server error." }, { status: 500 });
  }
}

// Keep authorization and error mapping above; apply policy to every returned response.
export async function withApiGuard(
  request: Request,
  options: ApiGuardOptions,
  handler: (context: ApiGuardContext) => Promise<Response>,
) {
  return secureResponse(await runApiGuard(request, options, handler), "privateNoStore");
}
