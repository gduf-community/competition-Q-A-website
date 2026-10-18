const WINDOW_MS = 30_000;
const failure = () => Response.json({ state: "unconfirmed", message: "发送确认失败：30秒内未确认结果，邮件仍可能发出。请查收邮箱，勿立即重发；迟到验证码可能已失效。" }, { status: 504 });

/** Opt-in streaming retains JSON compatibility for existing clients. No provider ID is exposed. */
export async function emailCodeResponse(request: Request,
  work: (signal: AbortSignal, onStarted: () => void) => Promise<Response>) {
  const controller = new AbortController();
  const signal = AbortSignal.any([request.signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(new Error("Email confirmation timeout")), WINDOW_MS);
  const streaming = request.headers.get("accept")?.includes("application/x-ndjson");
  const execute = async (onStarted: () => void) => {
    let abort: () => void = () => {};
    const expired = new Promise<Response>(resolve => {
      abort = () => resolve(failure());
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      const response = await Promise.race([work(signal, onStarted), expired]);
      return signal.aborted ? failure() : response;
    } catch {
      return signal.aborted ? failure() : Response.json({ message: "发送验证码失败，请稍后重试" }, { status: 500 });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
  if (!streaming) return execute(() => {});
  let closed = false;
  const stream = new ReadableStream({
    async start(output) {
      const write = (value: unknown) => { if (!closed) output.enqueue(new TextEncoder().encode(JSON.stringify(value) + "\n")); };
      const response = await execute(() => {
        if (!signal.aborted) write({ state: "sending", message: "服务器开始投送" });
      });
      if (!closed) {
        const payload = await response.json();
        if (closed) return;
        write({ ...payload, state: response.ok ? "sent" : payload.state === "unconfirmed" ? "unconfirmed" : "failed", status: response.status,
          retryAfter: response.headers.get("Retry-After") });
        closed = true;
        output.close();
      }
    },
    cancel() { closed = true; controller.abort(new Error("Client cancelled")); clearTimeout(timer); },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no" } });
}
