import { z } from "zod";
import { withApiGuard } from "@/lib/security/api-guard";
import { readLimitedJson } from "@/lib/security/application-json";
import { jsonWithPrivateNoStore as json } from "@/lib/security/response-headers";
import { enforceRateLimits, RateLimitExceededError } from "@/lib/security/rate-limit";
import { safeEmitSecurityEvent, resolveClientIp } from "@/lib/security/security-event";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { assertMessagingWritable, history, inbox, messagingFlags, MessagingError, moderate, pendingReports, preferences, preview,
  reportMessage, send, unread, updateMember } from "@/server/services/messaging-service";

const id = z.uuid().transform(s => s.toLowerCase());
const seq = z.number().int().min(0).max(2147483647);
const cursor = z.string().regex(/^(0|[1-9]\d{0,9})$/).transform(Number).pipe(seq);
const source = z.union([
  z.strictObject({ kind: z.enum(["team", "application", "membership", "admin", "site"]), id }),
  z.strictObject({ kind: z.literal("registration"), id: z.string().trim().min(1).max(32) }),
]);
const plain = (limit: number) => z.string().max(limit)
  .transform(value => sanitizePlainText(value, { neutralizeHtmlBrackets: false })).pipe(z.string().min(1));
const text = plain(1000);
const outgoing = z.union([z.strictObject({ source, text }), z.strictObject({ threadId: id, text })]);
const settings = z.union([z.strictObject({ muted: z.boolean() }), z.strictObject({ blocked: z.boolean() })]);
const paging = z.strictObject({ before: cursor.optional(), after: cursor.optional() })
  .refine(input => input.before === undefined || input.after === undefined);
const beforeThread = z.union([id, z.templateLiteral([z.uuid(), "~", z.iso.datetime({ precision: 6 })])]);
const listing = z.strictObject({ before: beforeThread.optional(), kind: z.enum(["team", "admin", "site"]).optional() });

const missing = () => json({ code: "NOT_FOUND", message: "未找到私聊入口。" }, { status: 404 });
const invalid = () => json({ code: "INVALID_INPUT", message: "请检查消息内容和请求参数。" }, { status: 422 });

type Params = { params: Promise<{ path: string[] }> };
async function handle(request: Request, { params }: Params) {
  const { path } = await params;
  const [operation, threadId, command] = path;
  const reading = request.method === "GET";
  const flags = messagingFlags();
  if (!flags.enabled && !(reading && path.length === 1 && operation === "unread")) return missing();
  const sending = !reading && operation === "send";
  const reporting = !reading && operation === "report";
  return withApiGuard(request, {
    scope: "api:messaging", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: reading ? "messaging:read" : "messaging:write", limit: reading ? 180 : 100, windowMs: 60_000 },
    onError() { return json({ code: "SERVICE_UNAVAILABLE", message: "私聊服务暂不可用，请稍后重试。" }, { status: 503 }); },
  }, async ({ sessionUser }) => {
    if (!sessionUser.id || sessionUser.source !== "authjs") return missing();
    const actor = { ...sessionUser, id: sessionUser.id };
    const expected = request.headers.get("x-messaging-user-id");
    if (expected !== null && expected !== actor.id)
      return json({ code: "ACCOUNT_CHANGED", message: "登录账号已切换，请刷新。" }, { status: 409 });
    const query = new URL(request.url).searchParams;
    if (query.size !== new Set(query.keys()).size || (query.size && (!reading || operation !== "threads"))) return invalid();
    try {
      if (reading) {
        if (operation === "unread" && path.length === 1) return json(await unread(actor));
        if (operation === "reports" && path.length === 1) return json(await pendingReports(actor));
        if (operation !== "threads" || path.length > 2) return missing();
        const args = Object.fromEntries(query);
        return json(threadId ? await history(actor, id.parse(threadId), paging.parse(args))
          : await inbox(actor, listing.parse(args)));
      }

      if (path.length !== 1 && !(operation === "threads" && path.length === 3)) return missing();
      if (sending || operation === "preferences") assertMessagingWritable(flags);
      if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return invalid();
      const body = await readLimitedJson(request, "私信", 16_384);
      if (body instanceof Response) return body;
      if (sending || reporting) {
        const namespace = "messaging:" + operation;
        await enforceRateLimits([
          { namespace, key: "user:" + actor.id, limit: sending ? 30 : 10, windowMs: 60_000, requireDistributedInProduction: true },
          { namespace, key: "ip:" + (resolveClientIp(request) ?? "unknown"), limit: sending ? 600 : 200, windowMs: 60_000 },
        ]);
      }
      switch (operation) {
        case "resolve":
          return json(await preview(actor, z.strictObject({ source }).parse(body).source));
        case "send": {
          const input = outgoing.parse(body);
          const key = id.parse(request.headers.get("Idempotency-Key"));
          return json(await send(actor, input, input.text, key));
        }
        case "threads":
          if (command !== "read" && command !== "settings") return missing();
          await updateMember(actor, id.parse(threadId), command === "read" ? z.strictObject({ seq }).parse(body) : settings.parse(body));
          break;
        case "preferences": {
          const input = z.strictObject({ teamId: id, acceptsMessages: z.boolean() }).parse(body);
          await preferences(actor, input.teamId, input.acceptsMessages);
          break;
        }
        case "report": {
          const input = z.strictObject({ messageId: id, reason: plain(500) }).parse(body);
          await reportMessage(actor, input.messageId, input.reason);
          break;
        }
        case "reports": {
          const input = z.strictObject({ id, action: z.enum(["restrict", "dismiss"]) }).parse(body);
          await moderate(actor, input.id, input.action);
          break;
        }
        default: return missing();
      }
      return json({ ok: true });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) return invalid();
      const limited = error instanceof RateLimitExceededError;
      if (!limited && !(error instanceof MessagingError)) throw error;
      const status = limited ? 429 : error.status;
      if (status === 403 || status === 429) {
        await safeEmitSecurityEvent({ source: "app", eventType: status === 403 ? "security.permission_denied" : "messaging.rate_limited",
          userId: actor.id, ip: resolveClientIp(request), method: request.method, path: "/api/me/messages", status });
      }
      return json({ code: limited ? "RATE_LIMITED" : error.code, message: error.message }, {
        status, headers: limited ? { "Retry-After": String(error.retryAfterSeconds) } : undefined,
      });
    }
  });
}

export function GET(request: Request, context: Params) { return handle(request, context); }
export function POST(request: Request, context: Params) { return handle(request, context); }
