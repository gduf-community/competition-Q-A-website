import { NextResponse } from "next/server";
import { z } from "zod";
import { questionCommandSchema } from "@/lib/contracts/questions";
import { withApiGuard } from "@/lib/security/api-guard";
import { RateLimitConfigurationError, RateLimitExceededError } from "@/lib/security/rate-limit";
import { executeQuestionCommand } from "@/server/services/question-service";

const safeErrors = new Set(["请先登录。", "请先登录后再提问。", "请先登录后再回答。", "请先登录后再评论。",
  "比赛不存在或暂不可提问。", "问题不存在。", "问题与比赛不匹配。", "回答与问题不匹配。",
  "父评论必须属于同一问题和回答。", "该问题已关闭，无法回答。", "回答不存在。", "评论不存在。", "评论与比赛不匹配。"]);
const permissionErrors = new Set(["只有提问者或管理员可以采纳回答。", "当前角色无权管理该比赛的问答内容。",
  "只能删除自己发布的内容，或由管理员操作。"]);

export async function POST(request: Request) {
  return withApiGuard(request, { scope: "api:questions:commands", auth: true,
    rateLimit: { namespace: "api:questions:commands", limit: 60, windowMs: 60_000 },
    onError(error) {
      if (error instanceof RateLimitExceededError) return NextResponse.json({ message: error.message },
        { status: 429, headers: { "Retry-After": String(error.retryAfterSeconds) } });
      if (error instanceof RateLimitConfigurationError) return NextResponse.json({ message: "安全限流服务暂不可用，请稍后重试。" }, { status: 503 });
      if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ message: "问答参数不合法，请检查后重试。" }, { status: 400 });
      if (error instanceof Error && permissionErrors.has(error.message)) return NextResponse.json({ message: error.message }, { status: 403 });
      if (error instanceof Error && safeErrors.has(error.message)) return NextResponse.json({ message: error.message }, { status: 400 });
      return NextResponse.json({ message: "问答操作失败，请稍后再试。" }, { status: 500 });
    },
  }, async ({ request: guardedRequest, sessionUser }) => {
    // Read only after authentication/CSRF/rate limiting, including the legacy adapter.
    const maxBytes = 256 * 1024;
    const tooLarge = () => NextResponse.json({ message: "请求正文超出限额。" }, { status: 413 });
    if (Number(guardedRequest.headers.get("content-length")) > maxBytes) return tooLarge();
    const reader = guardedRequest.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      if (reader) for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) { await reader.cancel(); return tooLarge(); }
        chunks.push(value);
      }
    } finally { reader?.releaseLock(); }
    let raw: string;
    try { raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); }
    catch { throw new SyntaxError("Invalid UTF-8 JSON"); }
    const body = JSON.parse(raw);
    const legacy = new URL(guardedRequest.url).pathname === "/api/questions";
    const payload = questionCommandSchema.parse(legacy ? { ...body, operation: "ask" } : body);
    const result = await executeQuestionCommand(payload, { userId: sessionUser.id!, role: sessionUser.role,
      roles: sessionUser.roles, scopedCompetitionIds: sessionUser.scopedCompetitionIds });
    return NextResponse.json({ result }, { status: ["ask", "answer", "comment"].includes(payload.operation) ? 201 : 200 });
  });
}
