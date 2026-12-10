import { randomUUID } from "node:crypto";

type Phase = "data" | "query" | "assets" | "eligibility" | "storage";
type Resource = "access" | "session" | "homepage" | "notices" | "awards" | "award-years" | "award-year" | "award" | "award-page" | "asset";

/** API spans end at Response creation, before body transfer. Child spans may overlap. */
export async function withPublicReadTiming(
  request: Request,
  resource: Resource,
  handler: (request: Request, measure: <T>(phase: Phase, operation: () => Promise<T>) => Promise<T>) => Promise<Response>,
) {
  const started = performance.now();
  const requestId = randomUUID();
  const headers = new Headers(request.headers);
  // Never reflect a caller-supplied ID into the diagnostic response or logs.
  headers.set("x-request-id", requestId);
  const correlatedRequest = new Request(request, { headers });
  const phases = new Map<Phase, number>();
  let status = 500;
  try {
    const response = await handler(correlatedRequest, async (phase, operation) => {
      const start = performance.now();
      try { return await operation(); }
      finally { phases.set(phase, (phases.get(phase) ?? 0) + performance.now() - start); }
    });
    status = response.status;
    response.headers.set("X-Request-Id", requestId);
    response.headers.set("Server-Timing", [
      `api;dur=${(performance.now() - started).toFixed(1)}`,
      ...[...phases].map(([phase, ms]) => `${phase};dur=${ms.toFixed(1)}`),
    ].join(", "));
    return response;
  } finally {
    // Finite labels and numbers only: no URL, SQL, object key, identity, or error text.
    console.info("[api:public-read:timing]", JSON.stringify({
      requestId, resource, status, durationMs: performance.now() - started,
      phases: Object.fromEntries(phases),
    }));
  }
}
