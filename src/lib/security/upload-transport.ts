import { NextRequest } from "next/server";
import { transportGuard } from "./transport-guard";
// Header-only construction deliberately never clones or consumes the upload body.
export async function withUploadTransport(request: Request, handler: () => Promise<Response>) {
  const gate = await transportGuard(new NextRequest(request.url, { method: request.method, headers: request.headers }));
  if (gate.headers.get("x-middleware-next") !== "1") return gate;
  const response = await handler();
  gate.headers.forEach((value, name) => {
    if (!name.startsWith("x-middleware-") && name !== "set-cookie") response.headers.set(name, value);
  });
  for (const cookie of gate.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
  return response;
}
