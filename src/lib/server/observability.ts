import { randomUUID } from "node:crypto";
import { logApiError, trackEvent, type EventLogInput } from "@/server/repositories/observability-repository";

interface ApiErrorContext {
  scope: string;
  request: Request;
  userId?: string | null;
  statusCode?: number;
  detail?: Record<string, unknown>;
}

function resolveRequestId(request: Request) {
  const fromHeader = request.headers.get("x-request-id")?.trim();
  if (fromHeader) return fromHeader;
  return randomUUID();
}

function sanitizeErrorMessage(error: unknown) {
  if (!(error instanceof Error)) {
    return "unknown-error";
  }
  if (process.env.NODE_ENV !== "production") {
    return `${error.name}: ${error.message}`;
  }
  return error.name;
}

function toErrorName(error: unknown) {
  if (error instanceof Error && error.name) {
    return error.name;
  }
  return "UnknownError";
}

export async function reportApiError(error: unknown, context: ApiErrorContext) {
  try {
    const requestId = resolveRequestId(context.request);
    const method = context.request.method;
    const path = new URL(context.request.url).pathname;
    const errorName = toErrorName(error);
    const safeMessage = sanitizeErrorMessage(error);

    console.error(
      `[${context.scope}] failed requestId=${requestId} method=${method} path=${path} error=${errorName}`,
    );

    await logApiError({
      requestId,
      scope: context.scope,
      method,
      path,
      userId: context.userId ?? null,
      statusCode: context.statusCode ?? null,
      errorName,
      errorMessage: safeMessage,
      detail: context.detail ?? {},
    });
  } catch (loggingError) {
    console.error("[observability] write api error log failed:", loggingError);
  }
}

export async function reportEvent(input: EventLogInput) {
  try {
    await trackEvent(input);
  } catch (loggingError) {
    console.error("[observability] write event log failed:", loggingError);
  }
}
