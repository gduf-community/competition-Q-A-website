import { createHash } from "node:crypto";
import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/session";
import { getDb, type Database } from "@/lib/db/client";
import { competitions, competitionTeams, roleAssignments, teamActionLogs, teamCommandReceipts, teamJoinApplications, teamMemberships, teamNotificationOutbox, users } from "@/lib/db/schema";
import type { CreateTeamInput, TeamApplication, TeamApplicationStatus, TeamCommandResult, TeamSummary } from "@/lib/contracts/teams";
import { createTeamSchema, joinTeamSchema, teamReviewSchema, teamVersionSchema, updateTeamSchema } from "@/lib/contracts/teams";
import { assertTeamEnrollmentEnabled, assertTeamVersion, assertTeamWindow, isTeamEnrollmentEnabled, nextTeamApplicationStatus, TEAM_POLICY_VERSION, TeamError, teamScopeKey } from "@/lib/team-policy";
import { assertCanReviewTeam, getTeamReviewScope } from "@/server/permissions/team-permissions";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Team = typeof competitionTeams.$inferSelect;
type CommandContext = { actor: SessionUser; idempotencyKey: string; requestId: string };
const PAGE_SIZE = 20;
const pendingStatuses: TeamApplicationStatus[] = ["pending_leader_review", "pending_admin_review"];
function notFound(): never { throw new TeamError("NOT_FOUND", "队伍或申请不存在。", 404); }
function denied(): never { throw new TeamError("FORBIDDEN", "无权执行该组队操作。", 403); }
function assertRecruiting(team: Team) {
  if (team.status !== "recruiting") throw new TeamError("TEAM_CLOSED", "队伍已停止招募。", 409);
}
function assertMutable(team: Team) {
  if (team.status === "frozen" || team.status === "dissolved") throw new TeamError("TEAM_FROZEN", "队伍已冻结或解散，不能直接修改。", 409);
}
export function parseTeamPage(value: string | null) {
  if (value === null) return 1;
  if (!/^[1-9]\d{0,5}$/.test(value)) throw new TeamError("INVALID_PAGE", "页码不合法。", 422);
  return Number(value);
}
async function databaseNow(tx: Tx) {
  const result = await tx.execute<{ now: Date }>(sql`select clock_timestamp() as now`);
  return new Date(result.rows[0].now);
}
async function lockCompetition(tx: Tx, id: string) {
  const [competition] = await tx.select().from(competitions).where(eq(competitions.id, id)).for("share");
  if (!competition) notFound();
  return competition;
}
async function lockUser(tx: Tx, id: string) {
  const [user] = await tx.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, id)).for("no key update");
  if (!user || user.status !== "active") denied();
}
async function currentActor(tx: Tx, actor: SessionUser) {
  if (!actor.id || actor.source !== "authjs") denied();
  // Hold current assignments against concurrent revocation until the command commits.
  await tx.select({ id: roleAssignments.id }).from(roleAssignments).where(eq(roleAssignments.userId, actor.id)).for("share");
  const current = await resolveCurrentSessionUser(actor.id, actor.sessionVersion, tx);
  if (!current) denied();
  return current;
}
async function activeCount(tx: Tx, teamId: string) {
  return (await tx.select({ value: count() }).from(teamMemberships).where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.status, "active"))))[0].value;
}
async function assertScopeAvailable(tx: Tx, scopeKey: string, userId: string, includePending: boolean) {
  const [member] = await tx.select({ id: teamMemberships.id }).from(teamMemberships)
    .where(and(eq(teamMemberships.scopeKey, scopeKey), eq(teamMemberships.userId, userId), eq(teamMemberships.status, "active"))).limit(1);
  if (member) throw new TeamError("MEMBERSHIP_SCOPE_CONFLICT", "你在该比赛及子赛道已有正式队伍。", 409);
  if (includePending) {
    const [pending] = await tx.select({ id: teamJoinApplications.id }).from(teamJoinApplications)
      .where(and(eq(teamJoinApplications.scopeKey, scopeKey), eq(teamJoinApplications.applicantUserId, userId), inArray(teamJoinApplications.status, pendingStatuses))).limit(1);
    if (pending) throw new TeamError("APPLICATION_SCOPE_CONFLICT", "你在该比赛及子赛道已有待处理申请。", 409);
  }
}
async function log(tx: Tx, context: { actor: Pick<SessionUser, "id">; requestId: string }, teamId: string, action: string, fromStatus: string | null, toStatus: string | null, applicationId: string | null = null, reason: string | null = null, effectiveGrantId: string | null = null) {
  await tx.insert(teamActionLogs).values({ actorId: context.actor.id!, teamId, applicationId, action, fromStatus, toStatus, reason,
    effectiveGrantId, requestId: context.requestId, policyVersion: TEAM_POLICY_VERSION });
}
async function notify(tx: Tx, userIds: string[], teamId: string, applicationId: string, status: TeamApplicationStatus, version: number) {
  await tx.insert(teamNotificationOutbox).values([...new Set(userIds)].map(userId => ({
    eventKey: applicationId + ":" + version + ":" + userId, userId, teamId, applicationId, eventType: "team.application." + status, payload: { status, version },
  })));
}
function postgresCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const source = error as { code?: string; cause?: unknown };
  return source.code ?? postgresCode(source.cause);
}
async function runCommand(context: CommandContext, operation: string, input: unknown, competitionId: string, execute: (tx: Tx, actor: SessionUser, now: Date) => Promise<TeamCommandResult>, authorize?: (tx: Tx, actor: SessionUser, now: Date) => Promise<void>) {
  if (!context.actor.id || context.actor.source !== "authjs") denied();
  if (!/^[a-zA-Z0-9:_-]{8,128}$/.test(context.idempotencyKey)) throw new TeamError("INVALID_IDEMPOTENCY_KEY", "请提供有效业务幂等键。", 422);
  assertTeamEnrollmentEnabled(competitionId);
  const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await getDb().transaction(async tx => {
        await lockCompetition(tx, competitionId);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${context.actor.id + ":" + operation + ":" + context.idempotencyKey}, 0))`);
        const actor = await currentActor(tx, context.actor);
        if (authorize) await authorize(tx, actor, await databaseNow(tx));
        const [receipt] = await tx.select().from(teamCommandReceipts).where(and(eq(teamCommandReceipts.actorId, actor.id!), eq(teamCommandReceipts.operation, operation), eq(teamCommandReceipts.idempotencyKey, context.idempotencyKey))).limit(1);
        if (receipt) {
          if (receipt.requestHash !== requestHash) throw new TeamError("IDEMPOTENCY_CONFLICT", "同一业务键不能用于不同请求。", 409);
          return receipt.result;
        }
        const result = await execute(tx, actor, await databaseNow(tx));
        await tx.insert(teamCommandReceipts).values({ actorId: actor.id!, operation, idempotencyKey: context.idempotencyKey, requestHash, result });
        return result;
      });
    } catch (error) {
      const code = postgresCode(error);
      if ((code === "40001" || code === "40P01") && attempt < 2) continue;
      if (code === "23505") throw new TeamError("SCOPE_CONFLICT", "成员或申请已存在，请刷新后重试。", 409);
      throw error;
    }
  }
  throw new TeamError("STATE_CONFLICT", "操作冲突，请重试。", 409);
}
export async function createTeam(input: unknown, context: CommandContext) {
  const body = createTeamSchema.parse(input);
  return runCommand(context, "team.create", body, body.competitionId, async (tx, actor, now) => {
    const competition = await lockCompetition(tx, body.competitionId);
    assertTeamWindow(competition, now);
    validateSubTrack(competition.subTracksJson, body);
    if (body.capacity > competition.maxTeamSize) throw new TeamError("INVALID_CAPACITY", "队伍容量超过比赛上限。", 422);
    await lockUser(tx, actor.id!);
    now = await databaseNow(tx);
    assertTeamWindow(competition, now);
    const scopeKey = teamScopeKey(body.competitionId, body.selectedSubTrack);
    await assertScopeAvailable(tx, scopeKey, actor.id!, true);
    const [team] = await tx.insert(competitionTeams).values({ ...body, selectedSubTrack: body.selectedSubTrack || null, captainUserId: actor.id!, scopeKey }).returning();
    await tx.insert(teamMemberships).values({ teamId: team.id, competitionId: team.competitionId, scopeKey, userId: actor.id!, role: "captain", origin: "create" });
    await log(tx, context, team.id, "team.create", null, team.status);
    return { teamId: team.id, teamVersion: team.version };
  });
}
function validateSubTrack(subTracks: string[], input: Pick<CreateTeamInput, "selectedSubTrack">) {
  const track = input.selectedSubTrack?.trim() || null;
  if ((subTracks.length > 0 && !track) || (track && !subTracks.includes(track))) throw new TeamError("INVALID_SUB_TRACK", "请选择有效子赛道。", 422);
}
async function loadTeamForWrite(teamId: string) {
  const [team] = await getDb().select().from(competitionTeams).where(eq(competitionTeams.id, teamId)).limit(1);
  if (!team) notFound();
  return team;
}
export async function commandTeam(teamId: string, action: "update" | "join" | "leave" | "dissolve", input: unknown, context: CommandContext) {
  const body = action === "update" ? updateTeamSchema.parse(input) : action === "join" ? joinTeamSchema.parse(input) : teamVersionSchema.parse(input);
  const initial = await loadTeamForWrite(teamId);
  return runCommand(context, "team." + action + ":" + teamId, body, initial.competitionId, async (tx, actor, now) => {
    const competition = await lockCompetition(tx, initial.competitionId);
    assertTeamWindow(competition, now);
    await lockUser(tx, actor.id!);
    const [team] = await tx.select().from(competitionTeams).where(eq(competitionTeams.id, teamId)).for("update");
    if (!team) notFound();
    now = await databaseNow(tx);
    assertTeamWindow(competition, now);
    assertTeamVersion(team.version, body.expectedVersion);
    assertMutable(team);
    if (action === "join") {
      assertRecruiting(team);
      await assertScopeAvailable(tx, team.scopeKey, actor.id!, true);
      if (await activeCount(tx, teamId) >= Math.min(team.capacity, competition.maxTeamSize)) throw new TeamError("TEAM_FULL", "队伍名额已满。", 409);
      const [attempt] = await tx.select({ value: sql<number>`coalesce(max(${teamJoinApplications.attemptNo}), 0)::int + 1` }).from(teamJoinApplications).where(and(eq(teamJoinApplications.teamId, teamId), eq(teamJoinApplications.applicantUserId, actor.id!)));
      const message = joinTeamSchema.parse(body).message;
      const [application] = await tx.insert(teamJoinApplications).values({ teamId, competitionId: team.competitionId, scopeKey: team.scopeKey, applicantUserId: actor.id!, message, attemptNo: attempt.value }).returning();
      await log(tx, context, teamId, "application.create", null, application.status, application.id);
      await notify(tx, [actor.id!, team.captainUserId], teamId, application.id, application.status, application.version);
      return { teamId, teamVersion: team.version, applicationId: application.id, status: application.status, version: application.version };
    }
    if (action === "leave") {
      if (team.captainUserId === actor.id) throw new TeamError("CAPTAIN_TRANSFER_REQUIRED", "队长不能直接退出；首版不开放自助转交。", 409);
      const [member] = await tx.update(teamMemberships).set({ status: "left", leftAt: now, version: sql`${teamMemberships.version} + 1` }).where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.userId, actor.id!), eq(teamMemberships.status, "active"))).returning();
      if (!member) denied();
      await log(tx, context, teamId, "membership.leave", "active", "left");
    } else {
      if (team.captainUserId !== actor.id) denied();
      if (action === "dissolve") {
        if (await activeCount(tx, teamId) !== 1) throw new TeamError("TEAM_HAS_MEMBERS", "仍有其他正式成员，不能解散。", 409);
        await tx.update(teamMemberships).set({ status: "left", leftAt: now, version: sql`${teamMemberships.version} + 1` }).where(and(eq(teamMemberships.teamId, teamId), eq(teamMemberships.status, "active")));
        await expireTeamPendingApplications(tx, context, teamId, "队伍已解散。", now);
        await log(tx, context, teamId, "team.dissolve", team.status, "dissolved");
      } else {
        const update = updateTeamSchema.parse(body);
        if (update.capacity > competition.maxTeamSize || update.capacity < await activeCount(tx, teamId)) throw new TeamError("INVALID_CAPACITY", "容量不能低于现有成员数或超过比赛上限。", 422);
        await tx.update(competitionTeams).set({ name: update.name, description: update.description, recruitmentText: update.recruitmentText, capacity: update.capacity, status: update.status ?? team.status }).where(eq(competitionTeams.id, teamId));
        await log(tx, context, teamId, "team.update", team.status, update.status ?? team.status);
      }
    }
    await tx.update(competitionTeams).set({ status: action === "dissolve" ? "dissolved" : undefined, updatedAt: now, version: team.version + 1 }).where(eq(competitionTeams.id, teamId));
    return { teamId, teamVersion: team.version + 1 };
  });
}
export async function reviewTeamApplication(applicationId: string, stage: "cancel" | "leader" | "admin" | "expire", input: unknown, context: CommandContext) {
  const body = (stage === "cancel" || stage === "expire") ? teamVersionSchema.parse(input) : teamReviewSchema.parse(input);
  const [initial] = await getDb().select().from(teamJoinApplications).where(eq(teamJoinApplications.id, applicationId)).limit(1);
  if (!initial) notFound();
  return runCommand(context, "application." + stage + ":" + applicationId, body, initial.competitionId, async (tx, actor, now) => {
    const competition = await lockCompetition(tx, initial.competitionId);
    if (stage !== "cancel" && stage !== "expire") assertTeamWindow(competition, now);
    await lockUser(tx, initial.applicantUserId);
    const [team] = await tx.select().from(competitionTeams).where(eq(competitionTeams.id, initial.teamId)).for("update");
    const [application] = await tx.select().from(teamJoinApplications).where(eq(teamJoinApplications.id, applicationId)).for("update");
    if (!team || !application) notFound();
    const latestActor = await resolveCurrentSessionUser(actor.id!, actor.sessionVersion, tx);
    if (!latestActor) denied();
    actor = latestActor;
    now = await databaseNow(tx);
    if (stage !== "cancel" && stage !== "expire") assertTeamWindow(competition, now);
    if (stage === "admin" && actor.id === application.applicantUserId) denied();
    if (stage === "cancel" && actor.id !== application.applicantUserId) denied();
    if (stage === "leader" && actor.id !== team.captainUserId) denied();
    const grant = (stage === "admin" || stage === "expire") ? assertCanReviewTeam(actor, team.competitionId, team.captainUserId, await databaseNow(tx)) : null;
    assertTeamVersion(application.version, body.expectedVersion);
    if (stage !== "expire") assertMutable(team);
    if (stage === "expire") {
      const closed = competition.status !== "registration_open" || Boolean(competition.registrationEndAt && now >= competition.registrationEndAt);
      if (!closed) throw new TeamError("STATE_CONFLICT", "组队窗口尚未结束，不能执行到期收尾。", 409);
    }
    const action = stage === "expire" ? "expire" : stage === "cancel" ? "cancel" : (stage + "_" + ("action" in body ? body.action : "")) as "leader_approve" | "leader_reject" | "admin_approve" | "admin_reject";
    const status = nextTeamApplicationStatus(application.status, action);
    let membershipId: string | undefined;
    if (status === "approved") {
      const [leaderLog] = await tx.select({ id: teamActionLogs.id }).from(teamActionLogs).where(and(eq(teamActionLogs.applicationId, applicationId), eq(teamActionLogs.action, "leader_approve"), eq(teamActionLogs.toStatus, "pending_admin_review"))).limit(1);
      if (!leaderLog) throw new TeamError("STATE_CONFLICT", "申请缺少有效初审记录。", 409);
      await assertScopeAvailable(tx, team.scopeKey, application.applicantUserId, false);
      if (await activeCount(tx, team.id) >= Math.min(team.capacity, competition.maxTeamSize)) throw new TeamError("TEAM_FULL", "队伍名额已满，待审不预留名额。", 409);
      const [member] = await tx.insert(teamMemberships).values({ teamId: team.id, competitionId: team.competitionId, scopeKey: team.scopeKey, userId: application.applicantUserId, role: "member", origin: "review", originApplicationId: application.id }).returning({ id: teamMemberships.id });
      membershipId = member.id;
      await tx.update(competitionTeams).set({ version: team.version + 1, updatedAt: now }).where(eq(competitionTeams.id, team.id));
    }
    const [updated] = await tx.update(teamJoinApplications).set({ status, version: application.version + 1, updatedAt: now }).where(and(eq(teamJoinApplications.id, application.id), eq(teamJoinApplications.version, body.expectedVersion), eq(teamJoinApplications.status, application.status))).returning();
    if (!updated) throw new TeamError("STALE_VERSION", "申请已变化，请刷新。", 409);
    const reason = stage === "expire" ? "组队窗口已结束；受控到期收尾（team-v1）。" : stage === "cancel" ? null : teamReviewSchema.parse(body).reason || null;
    await log(tx, context, team.id, action, application.status, status, application.id, reason, grant?.id ?? null);
    await notify(tx, [application.applicantUserId, team.captainUserId], team.id, application.id, status, updated.version);
    return { teamId: team.id, teamVersion: team.version + (membershipId ? 1 : 0), applicationId, status, version: updated.version, ...(membershipId ? { membershipId } : {}) };
  }, async (tx, actor, now) => {
    const [team] = await tx.select().from(competitionTeams).where(eq(competitionTeams.id, initial.teamId)).limit(1);
    if (!team) notFound();
    if (stage === "cancel" && actor.id !== initial.applicantUserId) denied();
    if (stage === "leader" && actor.id !== team.captainUserId) denied();
    if (stage === "admin" || stage === "expire") {
      if (actor.id === initial.applicantUserId) denied();
      assertCanReviewTeam(actor, initial.competitionId, team.captainUserId, now);
    }
  });
}

/** Explicit administrative housekeeping; requires a persisted active business actor, never an anonymous timer. */
export async function expireTeamApplicationsForCompetition(competitionId: string, context: CommandContext) {
  assertTeamEnrollmentEnabled(competitionId);
  const applications = await getDb().transaction(async tx => {
    await lockCompetition(tx, competitionId);
    const actor = await currentActor(tx, context.actor);
    assertCanReviewTeam(actor, competitionId, undefined, await databaseNow(tx));
    return tx.select({ id: teamJoinApplications.id, version: teamJoinApplications.version }).from(teamJoinApplications)
      .where(and(eq(teamJoinApplications.competitionId, competitionId), inArray(teamJoinApplications.status, pendingStatuses))).orderBy(teamJoinApplications.id).limit(100);
  });
  const expired: string[] = [];
  for (const application of applications) {
    await reviewTeamApplication(application.id, "expire", { expectedVersion: application.version },
      { ...context, idempotencyKey: createHash("sha256").update(context.idempotencyKey).digest("hex").slice(0, 48) + ":" + application.id });
    expired.push(application.id);
  }
  return { expired, hasMore: applications.length === 100 };
}

/** Caller holds competition then team locks; membership freeze and pending expiration share its transaction. */
export async function expireTeamPendingApplications(tx: Tx, context: { actor: Pick<SessionUser, "id">; requestId: string }, teamId: string, reason: string, now = new Date()) {
  const pending = await tx.select().from(teamJoinApplications).where(and(eq(teamJoinApplications.teamId, teamId), inArray(teamJoinApplications.status, pendingStatuses))).orderBy(teamJoinApplications.id).for("update");
  for (const application of pending) {
    await tx.update(teamJoinApplications).set({ status: "expired", updatedAt: now, version: application.version + 1 }).where(eq(teamJoinApplications.id, application.id));
    await log(tx, context, teamId, "application.expire", application.status, "expired", application.id, reason);
    await notify(tx, [application.applicantUserId], teamId, application.id, "expired", application.version + 1);
  }
}

const summarySelection = {
  id: competitionTeams.id, competitionId: competitionTeams.competitionId, competitionTitle: competitions.title,
  selectedSubTrack: competitionTeams.selectedSubTrack, name: competitionTeams.name, description: competitionTeams.description,
  recruitmentText: competitionTeams.recruitmentText, capacity: competitionTeams.capacity, status: competitionTeams.status, version: competitionTeams.version,
  createdAt: competitionTeams.createdAt,
  memberCount: sql<number>`(select count(*)::int from team_membership m where m.team_id = ${competitionTeams.id} and m.status = 'active')`,
};
function summaryDto(row: Omit<TeamSummary, "createdAt"> & { createdAt: Date }): TeamSummary { return { ...row, createdAt: row.createdAt.toISOString() }; }
function publicCompetition() { return and(sql`${competitions.status} not in ('draft','archived')`, eq(competitions.registrationMode, "team")); }
export async function listTeams(options: { competitionId?: string; selectedSubTrack?: string; recruiting?: boolean; page: number }) {
  const filter = and(publicCompetition(), sql`${competitionTeams.status} <> 'dissolved'`, options.competitionId ? eq(competitionTeams.competitionId, options.competitionId) : undefined,
    options.selectedSubTrack !== undefined ? sql`coalesce(${competitionTeams.selectedSubTrack}, '') = ${options.selectedSubTrack.trim()}` : undefined,
    options.recruiting ? eq(competitionTeams.status, "recruiting") : undefined);
  const db = getDb();
  const [rows, totals] = await Promise.all([
    db.select(summarySelection).from(competitionTeams).innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId)).where(filter).orderBy(desc(competitionTeams.createdAt), desc(competitionTeams.id)).limit(PAGE_SIZE).offset((options.page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(competitionTeams).innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId)).where(filter),
  ]);
  return { items: rows.map(summaryDto), total: totals[0].total, page: options.page, pageSize: PAGE_SIZE, enabled: options.competitionId ? isTeamEnrollmentEnabled(options.competitionId) : process.env.TEAM_ENROLLMENT_ENABLED === "true" };
}
export async function teamCompetitionOptions() {
  const enabled = process.env.TEAM_ENROLLMENT_ENABLED === "true";
  const allowedIds = enabled ? [...new Set((process.env.TEAM_ENROLLMENT_COMPETITION_IDS ?? "").split(",").map(value => value.trim().toLowerCase())
    .filter(value => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)))] : [];
  if (!allowedIds.length) return { items: [], enabled };
  const rows = await getDb().select({ id: competitions.id, title: competitions.title, subTracks: competitions.subTracksJson, maxTeamSize: competitions.maxTeamSize }).from(competitions)
    .where(and(publicCompetition(), inArray(competitions.id, allowedIds), sql`${competitions.maxTeamSize} >= 2`)).orderBy(desc(competitions.createdAt), desc(competitions.id));
  return { items: rows, enabled };
}
const applicationSelection = {
  id: teamJoinApplications.id, teamId: teamJoinApplications.teamId, teamName: competitionTeams.name, competitionId: teamJoinApplications.competitionId,
  competitionTitle: competitions.title, applicantName: users.name, status: teamJoinApplications.status, message: teamJoinApplications.message,
  version: teamJoinApplications.version, createdAt: teamJoinApplications.createdAt, updatedAt: teamJoinApplications.updatedAt,
};
function applicationDto(row: Omit<TeamApplication, "createdAt" | "updatedAt"> & { createdAt: Date; updatedAt: Date }): TeamApplication {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}
export async function listTeamApplications(actor: SessionUser, options: { role: "applicant" | "leader" | "admin"; page: number; status?: TeamApplicationStatus; competitionId?: string; teamId?: string }) {
  if (!actor.id) denied();
  const scope = options.role === "admin" ? getTeamReviewScope(actor) : undefined;
  if (scope && !scope.grants.length) denied();
  if (scope && options.competitionId && scope.allowedCompetitionIds && !scope.allowedCompetitionIds.includes(options.competitionId)) denied();
  const access: SQL | undefined = options.role === "applicant" ? eq(teamJoinApplications.applicantUserId, actor.id) : options.role === "leader" ? eq(competitionTeams.captainUserId, actor.id) :
    scope?.allowedCompetitionIds ? inArray(teamJoinApplications.competitionId, scope.allowedCompetitionIds) : undefined;
  if (options.teamId && options.role === "leader") {
    const team = await loadTeamForWrite(options.teamId);
    if (team.captainUserId !== actor.id) denied();
  }
  const filter = and(access, options.competitionId ? eq(teamJoinApplications.competitionId, options.competitionId) : undefined,
    options.teamId ? eq(teamJoinApplications.teamId, options.teamId) : undefined, options.status ? eq(teamJoinApplications.status, options.status) : undefined);
  const query = () => getDb().select(applicationSelection).from(teamJoinApplications).innerJoin(competitionTeams, eq(competitionTeams.id, teamJoinApplications.teamId))
    .innerJoin(competitions, eq(competitions.id, teamJoinApplications.competitionId)).innerJoin(users, eq(users.id, teamJoinApplications.applicantUserId));
  const [rows, totals] = await Promise.all([
    query().where(filter).orderBy(desc(teamJoinApplications.createdAt), desc(teamJoinApplications.id)).limit(PAGE_SIZE).offset((options.page - 1) * PAGE_SIZE),
    getDb().select({ total: count() }).from(teamJoinApplications).innerJoin(competitionTeams, eq(competitionTeams.id, teamJoinApplications.teamId)).where(filter),
  ]);
  return { items: rows.map(applicationDto), total: totals[0].total, page: options.page, pageSize: PAGE_SIZE, enabled: options.competitionId ? isTeamEnrollmentEnabled(options.competitionId) : process.env.TEAM_ENROLLMENT_ENABLED === "true",
    ...(options.role === "admin" ? { permissionCheckedAt: new Date().toISOString() } : {}) };
}
export async function myTeams(actor: SessionUser) {
  if (!actor.id) denied();
  const rows = await getDb().select(summarySelection).from(competitionTeams).innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId))
    .innerJoin(teamMemberships, and(eq(teamMemberships.teamId, competitionTeams.id), eq(teamMemberships.userId, actor.id), eq(teamMemberships.status, "active")))
    .orderBy(desc(competitionTeams.createdAt), desc(competitionTeams.id)).limit(100);
  const [applications, leaderApplications] = await Promise.all([
    listTeamApplications(actor, { role: "applicant", page: 1 }), listTeamApplications(actor, { role: "leader", page: 1 }),
  ]);
  return { teams: rows.map(summaryDto), applications: applications.items, leaderApplications: leaderApplications.items, enabled: process.env.TEAM_ENROLLMENT_ENABLED === "true" };
}
export async function teamDetail(id: string, actor: SessionUser) {
  const [row] = await getDb().select({ ...summarySelection, captainUserId: competitionTeams.captainUserId }).from(competitionTeams)
    .innerJoin(competitions, eq(competitions.id, competitionTeams.competitionId)).where(and(eq(competitionTeams.id, id), publicCompetition())).limit(1);
  if (!row) notFound();
  const { captainUserId, ...publicRow } = row;
  const isCaptain = Boolean(actor.id && actor.id === captainUserId);
  const memberships = actor.id ? await getDb().select({ id: teamMemberships.id }).from(teamMemberships).where(and(eq(teamMemberships.teamId, id), eq(teamMemberships.userId, actor.id), eq(teamMemberships.status, "active"))).limit(1) : [];
  const isMember = Boolean(memberships.length);
  const canReview = Boolean(getTeamReviewScope(actor).grants.find(grant => grant.scopeType === "global" || grant.competitionId === row.competitionId));
  const members = isMember || canReview ? await getDb().select({ id: teamMemberships.id, name: users.name, role: teamMemberships.role }).from(teamMemberships)
    .innerJoin(users, eq(users.id, teamMemberships.userId)).where(and(eq(teamMemberships.teamId, id), eq(teamMemberships.status, "active"))).orderBy(teamMemberships.joinedAt, teamMemberships.id).limit(100) : [];
  const applications = actor.id ? (await listTeamApplications(actor, { role: isCaptain ? "leader" : "applicant", teamId: id, page: 1 })).items : [];
  const visibleApplicationIds = applications.map(application => application.id);
  const logFilter = isCaptain || canReview ? eq(teamActionLogs.teamId, id) :
    actor.id && visibleApplicationIds.length ? and(eq(teamActionLogs.teamId, id), inArray(teamActionLogs.applicationId, visibleApplicationIds)) : undefined;
  const logs = logFilter ? await getDb().select({ id: teamActionLogs.id, applicationId: teamActionLogs.applicationId, action: teamActionLogs.action,
    fromStatus: teamActionLogs.fromStatus, toStatus: teamActionLogs.toStatus, reason: teamActionLogs.reason, actorName: users.name, createdAt: teamActionLogs.createdAt })
    .from(teamActionLogs).innerJoin(users, eq(users.id, teamActionLogs.actorId)).where(logFilter).orderBy(desc(teamActionLogs.createdAt), desc(teamActionLogs.id)).limit(100) : [];
  return { team: summaryDto(publicRow), members, isCaptain, isMember, applications, logs: logs.map(entry => ({ ...entry, createdAt: entry.createdAt.toISOString() })), enabled: isTeamEnrollmentEnabled(row.competitionId) };
}
