import type { SessionUser } from "@/lib/auth/session";
import { TeamError } from "@/lib/team-policy";

export function getTeamReviewScope(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">, now = new Date()) {
  const grants = actor.id && actor.source === "authjs" ? (actor.registrationGrants ?? []).filter(grant => {
    if (grant.revokedAt || (grant.expiresAt && grant.expiresAt <= now) || grant.clubSlug) return false;
    if (grant.scopeType === "global" && grant.competitionId === null)
      return ["super_admin", "business_admin", "temporary_admin"].includes(grant.role);
    return grant.scopeType === "competition" && Boolean(grant.competitionId) && ["competition_admin", "business_admin"].includes(grant.role);
  }) : [];
  return { grants, allowedCompetitionIds: grants.some(grant => grant.scopeType === "global") ? undefined : [...new Set(grants.map(grant => grant.competitionId!))] };
}
export function assertCanReviewTeam(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">, competitionId: string, captainUserId?: string, now = new Date()) {
  const grant = getTeamReviewScope(actor, now).grants.find(grant => grant.scopeType === "global" || grant.competitionId === competitionId);
  if (!grant || actor.id === captainUserId) throw new TeamError("FORBIDDEN", "无权执行组队截止收尾。", 403);
  return grant;
}
