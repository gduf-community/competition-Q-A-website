import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SessionUser } from "@/lib/auth/session";
import type { Database } from "@/lib/db/client";
import { competitions, competitionTeams, messageThreads, registrations, roleAssignments, siteTeamMembers, teamJoinApplications, teamMemberships, users } from "@/lib/db/schema";
import { isActiveRegistration } from "@/lib/registration-policy";
import { isTeamWindowOpen, isTeamEnrollmentEnabled, teamCapacity, teamCompetitionIds } from "@/lib/competition-team-enrollment";
import { pendingTeamStatuses } from "@/lib/team-policy";
import { assertCanReviewApplications } from "./competition-permissions";
import { getRegistrationDataScope } from "./registration-data-permissions";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Source = { kind: "team" | "application" | "membership" | "registration" | "admin" | "site"; id: string };
export type Context = {
  kind: "team" | "registration" | "admin" | "site";
  sourceId: string;
  ownerId: string;
  peerId: string;
  title: string;
  canSend: boolean;
  reason: string | null;
  grantId: string | null;
  registrationNo?: string;
  activeMember?: boolean;
  acceptsMessages?: boolean;
  hasApplication?: boolean;
};
type Thread = Pick<Context, "kind" | "sourceId" | "ownerId" | "peerId">;

export function moderationGrant(actor: Pick<SessionUser, "id" | "source" | "registrationGrants">) {
  return getRegistrationDataScope(actor).grants.find(grant => grant.role === "super_admin" && grant.clubSlug === null);
}

export function canContactUsers(actor: SessionUser) {
  return Boolean(moderationGrant(actor));
}

// Apply this before pagination and unread aggregation so even counts cannot leak after revocation.
export function visibleThreads(actor: SessionUser) {
  if (!actor.id || actor.source !== "authjs") return sql`false`;
  const t = messageThreads;
  const peer = eq(t.peerId, actor.id);
  const grantIds = getRegistrationDataScope(actor).grants.map(g => g.id);
  const current = sql`${inArray(roleAssignments.id, grantIds)} and user_id = ${actor.id}
    and revoked_at is null and club_slug is null and (expires_at is null or expires_at > clock_timestamp())`;
  const adminPermission = sql`exists (select 1 from role_assignment where ${current}
    and role = 'super_admin' and scope_type = 'global' and competition_id is null)`;
  const registrationPermission = sql`exists (select 1 from role_assignment where ${current} and (
    (scope_type = 'global' and competition_id is null and role in ('super_admin','business_admin'))
    or (scope_type = 'competition' and role = 'competition_admin' and role_assignment.competition_id = r.competition_id)))`;
  return sql`(${peer} or ${t.ownerId} = ${actor.id}) and (
    (${t.kind} = 'team' and exists (
      select 1 from competition_team where id = ${t.sourceId} and captain_user_id = ${t.ownerId}))
    or (${t.kind} = 'admin' and ${t.sourceId} = ${t.peerId} and (${peer} or ${adminPermission}))
    or (${t.kind} = 'site' and ${t.sourceId} = ${t.ownerId} and (${peer} or exists (
      select 1 from site_team_member where user_id = ${t.ownerId})))
    or (${t.kind} = 'registration' and exists (
      select 1 from registration r where r.id = ${t.sourceId} and r.applicant_user_id = ${t.peerId}
        and r.status <> 'draft' and (${peer} or ${registrationPermission})))
  )`;
}

// The student may be replying. Always check the operator's current grant, not the sender's cached roles.
async function managementGrant(tx: Tx, ownerId: string, competitionId: string | null, forWrite: boolean) {
  const query = tx.select({ grant: roleAssignments }).from(roleAssignments)
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(and(eq(users.status, "active"), eq(roleAssignments.userId, ownerId),
      isNull(roleAssignments.revokedAt), isNull(roleAssignments.clubSlug)));
  const rows = await (forWrite ? query.for("share", { of: roleAssignments }) : query);
  const operator = { id: ownerId, source: "authjs" as const, registrationGrants: rows.map(row => row.grant) };
  if (!competitionId) return moderationGrant(operator);

  // The review role and PII scope must come from the same raw assignment.
  const grant = getRegistrationDataScope(operator).grants.find(g =>
    g.scopeType === "global" || (g.role === "competition_admin" && g.competitionId === competitionId));
  if (!grant || (grant.role !== "super_admin" && grant.role !== "business_admin" && grant.role !== "competition_admin")) return;
  assertCanReviewApplications({ role: grant.role, scopedCompetitionIds: grant.competitionId ? [grant.competitionId] : [] }, competitionId);
  return grant;
}

async function managementContact(tx: Tx, actorId: string, source: Source, thread: Thread | undefined, forWrite: boolean): Promise<Context | null> {
  const ownerId = thread?.ownerId ?? actorId;
  let peerId = source.id, sourceId = source.id, competitionId: string | null = null;
  let title = "平台管理员联系", registrationNo: string | undefined;
  let reason: string | null = null;
  if (source.kind === "registration") {
    const query = tx.select({
      id: registrations.id, number: registrations.registrationNo, peerId: registrations.applicantUserId,
      status: registrations.status, competitionId: registrations.competitionId,
      title: competitions.title, competitionStatus: competitions.status,
    }).from(registrations).innerJoin(competitions, eq(competitions.id, registrations.competitionId))
      .where(eq(thread ? registrations.id : registrations.registrationNo, source.id));
    const [record] = await (forWrite ? query.for("share") : query);
    if (!record || record.status === "draft") return null;
    sourceId = record.id;
    peerId = record.peerId;
    competitionId = record.competitionId;
    registrationNo = record.number;
    title = record.title + " · 报名 " + registrationNo;
    const pilot = process.env.MESSAGING_REGISTRATION_COMPETITION_IDS?.trim();
    if (pilot && !pilot.split(",").some(id => id.trim().toLowerCase() === record.competitionId)) {
      if (!thread) return null;
      reason = "该比赛暂未开放报名私聊，仅可查看历史。";
    } else if (!isActiveRegistration(record.status) || ["draft", "archived"].includes(record.competitionStatus)) {
      reason = "报名已撤回或赛事不可用，仅可查看历史。";
    }
  }
  if (ownerId === peerId || (thread && thread.peerId !== peerId)) return null;
  const grant = await managementGrant(tx, ownerId, competitionId, forWrite);
  if (!grant && actorId === ownerId) return null;
  if (!grant) reason = "管理员授权已失效，仅可查看历史。";
  return { kind: source.kind === "registration" ? "registration" : "admin", sourceId, ownerId, peerId, title,
    registrationNo, canSend: !reason, reason, grantId: grant?.id ?? null };
}

async function teamContact(tx: Tx, actorId: string, source: Source, thread: Thread | undefined, forWrite: boolean): Promise<Context | null> {
  let teamId = source.id, peerId = thread?.peerId ?? actorId;
  if (source.kind === "application" || source.kind === "membership") {
    const [relation] = source.kind === "application"
      ? await tx.select({ teamId: teamJoinApplications.teamId, userId: teamJoinApplications.applicantUserId })
        .from(teamJoinApplications).where(eq(teamJoinApplications.id, source.id))
      : await tx.select({ teamId: teamMemberships.teamId, userId: teamMemberships.userId })
        .from(teamMemberships).where(and(eq(teamMemberships.id, source.id),
          eq(teamMemberships.role, "member"), eq(teamMemberships.status, "active")));
    if (!relation) return null;
    teamId = relation.teamId;
    peerId = relation.userId;
  }

  // Membership and application writes take the team's update lock first. Read their latest
  // state in a new statement after any lock wait, including the last slot being taken.
  if (forWrite) {
    await tx.select({ id: competitionTeams.id }).from(competitionTeams)
      .innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId))
      .where(eq(competitionTeams.id, teamId)).for("share");
  }
  const latest = tx.select({ id: teamJoinApplications.id, status: teamJoinApplications.status })
    .from(teamJoinApplications).where(and(eq(teamJoinApplications.teamId, teamId), eq(teamJoinApplications.applicantUserId, peerId)))
    .orderBy(desc(teamJoinApplications.attemptNo)).limit(1).as("latest");
  const [team] = await tx.select({
    captain: competitionTeams.captainUserId, name: competitionTeams.name, capacity: competitionTeams.capacity,
    accepts: competitionTeams.acceptsMessages, teamStatus: competitionTeams.status, competitionId: competitions.id,
    title: competitions.title, status: competitions.status, maxTeamSize: competitions.maxTeamSize,
    registrationMode: competitions.registrationMode, registrationStartAt: competitions.registrationStartAt,
    registrationEndAt: competitions.registrationEndAt,
    applicationId: latest.id, applicationStatus: latest.status, memberId: teamMemberships.id,
    size: sql<number>`(select count(*)::int from team_membership where team_id = ${teamId} and status = 'active')`,
  }).from(competitionTeams).innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId))
    .leftJoin(teamMemberships, and(eq(teamMemberships.teamId, competitionTeams.id), eq(teamMemberships.userId, peerId),
      eq(teamMemberships.status, "active"), eq(teamMemberships.role, "member")))
    .leftJoin(latest, sql`true`)
    .where(eq(competitionTeams.id, teamId));
  if (!team || team.captain === peerId || (thread && team.captain !== thread.ownerId) ||
      (source.kind !== "team" && team.captain !== actorId)) return null;
  if (!thread && (team.status === "draft" || team.status === "archived")) return null;

  if (source.kind === "membership" && team.memberId !== source.id) return null;
  if (source.kind === "application" && team.applicationId !== source.id) return null;
  const pending = team.applicationStatus !== null && pendingTeamStatuses.includes(team.applicationStatus);
  let reason: string | null = null;
  if (!isTeamEnrollmentEnabled(team.competitionId) || team.registrationMode !== "team" || team.status === "draft" ||
      team.status === "archived" || team.teamStatus === "dissolved") {
    reason = "队伍或比赛已不可用，仅可查看历史。";
  } else if (!team.memberId) {
    if (team.applicationId && !pending) reason = "申请或队员关系已经结束，仅可查看历史。";
    else if (team.teamStatus !== "recruiting" || team.size >= teamCapacity(team.capacity, team.maxTeamSize))
      reason = "队伍已停止招募或满员，仅可查看历史。";
    else if (!isTeamWindowOpen(team)) reason = "当前不在组队开放时间内。";
  }
  return { kind: "team", sourceId: teamId, ownerId: team.captain, peerId, title: team.name + " · " + team.title,
    grantId: null, canSend: !reason, reason, activeMember: Boolean(team.memberId), hasApplication: pending, acceptsMessages: team.accepts };
}

async function siteContact(tx: Tx, ownerId: string, peerId: string, forWrite: boolean, existing: boolean): Promise<Context | null> {
  if (ownerId === peerId) return null;
  const query = tx.select().from(siteTeamMembers).where(eq(siteTeamMembers.userId, ownerId));
  const [member] = await (forWrite ? query.for("share") : query);
  if (!existing && !member?.acceptsMessages) return null;
  return {
    kind: "site", ownerId, peerId, sourceId: ownerId, title: "网站团队咨询", grantId: null,
    canSend: Boolean(member?.acceptsMessages),
    reason: member?.acceptsMessages ? null : "该成员已停止接受咨询，仅可查看历史。",
  };
}

export async function resolveContact(tx: Tx, actor: SessionUser, source: Source, forWrite = false): Promise<Context | null> {
  if (actor.source !== "authjs" || !actor.id) return null;
  if (source.kind === "site") return siteContact(tx, source.id, actor.id, forWrite, false);
  return source.kind === "registration" || source.kind === "admin"
    ? managementContact(tx, actor.id, source, undefined, forWrite)
    : teamContact(tx, actor.id, source, undefined, forWrite);
}

export async function checkContact(tx: Tx, actor: SessionUser, thread: Thread, forWrite = false): Promise<Context | null> {
  if (actor.source !== "authjs" || !actor.id || (actor.id !== thread.ownerId && actor.id !== thread.peerId)) return null;
  if (thread.kind === "site") {
    if (thread.sourceId !== thread.ownerId) return null;
    return siteContact(tx, thread.ownerId, thread.peerId, forWrite, true);
  }
  const source = { kind: thread.kind, id: thread.sourceId };
  return thread.kind === "team"
    ? teamContact(tx, actor.id, source, thread, forWrite)
    : managementContact(tx, actor.id, source, thread, forWrite);
}

export async function setContactPreference(tx: Tx, actor: SessionUser, teamId: string, accept: boolean): Promise<boolean> {
  if (actor.source !== "authjs" || !actor.id) return false;
  const [row] = await tx.update(competitionTeams).set({ acceptsMessages: accept }).where(and(
    eq(competitionTeams.id, teamId), eq(competitionTeams.captainUserId, actor.id),
    inArray(competitionTeams.status, ["recruiting", "closed"]), inArray(competitionTeams.competitionId, teamCompetitionIds()),
  )).returning({ id: competitionTeams.id });
  return Boolean(row);
}
