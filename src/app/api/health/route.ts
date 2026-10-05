import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("ready") !== "1") {
    return jsonWithPrivateNoStore({ status: "ok" });
  }
  try {
    await getDb().execute(sql`select 1`);
    return jsonWithPrivateNoStore({ status: "ready" });
  } catch {
    return jsonWithPrivateNoStore({ status: "unavailable" }, { status: 503 });
  }
}

