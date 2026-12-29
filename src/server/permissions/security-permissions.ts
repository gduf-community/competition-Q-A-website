import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { isSessionExpired, resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import type { SessionUser } from "@/lib/auth/session";
import type { Database } from "@/lib/db/client";

// The database snapshot has current grants, while the original session owns the signed deadline.
export async function resolveSecurityOperator(actor: SessionUser, tx: Pick<Database, "select">) {
  if (!actor.id) return undefined;
  const current = await resolveCurrentSessionUser(actor.id, actor.sessionVersion ?? 0, tx);
  if (!current || !canManageSecurityCenter(current) || isSessionExpired(actor)) return undefined;
  return current;
}
