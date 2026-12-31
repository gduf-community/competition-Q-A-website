import type { SessionUser } from "@/lib/auth/session";
import { currentAssignments } from "@/lib/auth/role-utils";

export const REGISTRATION_DATA_POLICY_VERSION = "registration-pii-v1";

export class RegistrationDataError extends Error {
  constructor(message: string, readonly status: 403 | 413) {
    super(message);
  }
}

/** Keep capability and scope on the same raw grant; never normalize legacy roles. */
export function getRegistrationDataScope(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">, now = new Date()) {
  const grants = actor.id && actor.source === "authjs"
    ? currentAssignments(actor.registrationGrants ?? [], now).filter(grant => {
        if (grant.clubSlug) return false;
        if (grant.scopeType === "global" && grant.competitionId === null) {
          return grant.role === "super_admin" || grant.role === "business_admin";
        }
        return grant.scopeType === "competition" && Boolean(grant.competitionId) &&
          (grant.role === "competition_admin" || grant.role === "business_admin");
      })
    : [];
  return {
    grants,
    allowedCompetitionIds: grants.some(grant => grant.scopeType === "global")
      ? undefined
      : [...new Set(grants.map(grant => grant.competitionId!))],
  };
}

export function assertCanReadRegistrationPII(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">, competitionId?: string) {
  const grant = getRegistrationDataScope(actor).grants.find(grant =>
    grant.scopeType === "global" || (competitionId && grant.competitionId === competitionId));
  if (!grant) throw new RegistrationDataError("无权读取该比赛报名个人信息。", 403);
  return grant;
}

export function assertCanExportRegistrationPII(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">, competitionId?: string) {
  if (!competitionId) throw new RegistrationDataError("导出必须指定单个比赛。", 403);
  return assertCanReadRegistrationPII(actor, competitionId);
}
