import type { SessionUser } from "@/lib/auth/session";
import { OfficialAwardError } from "@/lib/contracts/official-awards";
import { getRegistrationDataScope } from "./registration-data-permissions";

type AwardActor = Pick<SessionUser, "id" | "source" | "registrationGrants">;
export function getOfficialAwardsScope(actor: AwardActor, now = new Date()) {
  return getRegistrationDataScope(actor, now);
}
// Preserve existing deployments. Once configured, only an explicit true permits writes.
export function officialAwardWritesEnabled() {
  return (process.env.OFFICIAL_AWARDS_WRITES_ENABLED ?? "true") === "true";
}
export function assertOfficialAwardWritesEnabled() {
  if (!officialAwardWritesEnabled()) throw new OfficialAwardError("AWARD_READ_ONLY", 503, "官方获奖名单暂时只读，请稍后再提交。");
}
export function getOfficialAwardsCapabilities(actor: AwardActor) {
  const scope = getOfficialAwardsScope(actor);
  return { canReadOfficialAwards: scope.grants.length > 0, canManageOfficialAwards: scope.grants.length > 0 && officialAwardWritesEnabled(),
    officialAwardsCompetitionIds: scope.allowedCompetitionIds ?? null }; // null = global, [] = denied
}
export function assertCanReadOfficialAwards(actor: AwardActor, competitionId?: string) {
  if (!actor.id || actor.source !== "authjs") throw new OfficialAwardError("AUTH_REQUIRED", 401, "请先登录。");
  const grant = getOfficialAwardsScope(actor).grants.find(g => g.scopeType === "global" || (competitionId && g.competitionId === competitionId));
  if (!grant) throw new OfficialAwardError("AWARD_SCOPE_DENIED", 403, "无权访问该比赛官方获奖数据。");
  return grant;
}
export const assertCanManageOfficialAwards = assertCanReadOfficialAwards;
export function assertCanExportOfficialAwards(actor: AwardActor, competitionId: string) {
  if (!competitionId) throw new OfficialAwardError("AWARD_SCOPE_DENIED", 403, "导出必须指定比赛。");
  return assertCanReadOfficialAwards(actor, competitionId);
}
