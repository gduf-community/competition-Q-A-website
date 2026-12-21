import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { messageThreads as threads, messageMembers as members, messages, messageBlocks as blocks,
  messageAudit as audit, messageReports as reports, roleAssignments, users, registrations,
  competitionTeams, competitions } from "@/lib/db/schema";
import { resolveCurrentSessionUser, type SessionUser } from "@/lib/auth/session";
import { isSessionExpired } from "@/lib/auth/operator-session";
import { protectMessage, readProtectedMessage } from "@/lib/security/personal-data";
import { canContactUsers, checkContact, moderationGrant, resolveContact, setContactPreference, visibleThreads,
  type Context, type Source } from "@/server/permissions/messaging-permissions";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Thread = typeof threads.$inferSelect;
type Target = { threadId: string } | { source: Source };
type Actor = SessionUser & { id: string };

export class MessagingError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
function denied(): never { throw new MessagingError(403, "FORBIDDEN", "无法访问该会话或联系人。"); }
function conflict(reason: string): never { throw new MessagingError(409, "UNAVAILABLE", reason); }
export function messagingFlags() {
  const enabled = process.env.MESSAGING_ENABLED === "true";
  return {
    enabled, readOnly: enabled && process.env.MESSAGING_READ_ONLY === "true",
    team: enabled && process.env.MESSAGING_TEAM_ENABLED === "true",
    registration: enabled && process.env.MESSAGING_REGISTRATION_ENABLED === "true",
    admin: enabled && process.env.MESSAGING_ADMIN_ENABLED === "true",
  };
}

export function assertMessagingWritable(flags = messagingFlags()) {
  if (flags.readOnly) throw new MessagingError(409, "READ_ONLY", "私聊暂时只读。");
}

function otherId(pair: Pick<Context, "ownerId" | "peerId">, actor: Actor) {
  return actor.id === pair.ownerId ? pair.peerId : pair.ownerId;
}

// A team, grant or report lock may outlast the original token even after accounts were locked.
function writeMessageState<T>(actor: Actor, write: (tx: Tx) => Promise<T>) {
  return getDb().transaction(async tx => {
    const result = await write(tx);
    if (isSessionExpired(actor)) denied();
    return result;
  });
}

// Settings, restrictions and concurrent first sends share this lock order.
async function lockAccounts(tx: Tx, actor: Actor, other?: string) {
  const ids = other ? [actor.id, other] : [actor.id];
  const rows = await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids))
    .orderBy(asc(users.id)).for("no key update");
  if (rows.length !== ids.length) denied();
  await tx.select({ id: roleAssignments.id }).from(roleAssignments)
    .where(eq(roleAssignments.userId, actor.id)).for("share");
  const fresh = await resolveCurrentSessionUser(actor.id, actor.sessionVersion, tx);
  if (!fresh || isSessionExpired(actor)) denied();
  return { ...fresh, id: actor.id };
}

async function byId(tx: Tx, actor: Actor, id: string) {
  const [thread] = await tx.select().from(threads).where(and(eq(threads.id, id), visibleThreads(actor)));
  if (!thread) denied();
  return thread;
}

async function resolveTarget(tx: Tx, actor: Actor, target: Target, write = false) {
  if ("threadId" in target) {
    const thread = await byId(tx, actor, target.threadId);
    const contact = await checkContact(tx, actor, thread, write);
    if (!contact) denied();
    return { thread, contact };
  }
  const contact = await resolveContact(tx, actor, target.source, write);
  if (!contact) denied();
  if (!messagingFlags()[contact.kind]) conflict("该私聊入口已关闭。");
  const [thread] = await tx.select().from(threads).where(and(
    eq(threads.kind, contact.kind), eq(threads.sourceId, contact.sourceId),
    eq(threads.ownerId, contact.ownerId), eq(threads.peerId, contact.peerId),
  ));
  if (!thread && !contact.canSend) conflict(contact.reason ?? "暂时无法联系。");
  if (!thread && contact.acceptsMessages === false && !contact.activeMember && !contact.hasApplication)
    conflict("队长已关闭新咨询。");
  return { thread, contact };
}

function unreadCount(actor: Actor) {
  return sql<number>`(select count(*)::int from messaging_message m
    where m.thread_id = ${threads.id} and m.sender_id <> ${actor.id} and m.seq > ${members.readSeq})`;
}

export async function unread(actor: Actor) {
  const flags = messagingFlags();
  const canModerate = flags.enabled && canContactUsers(actor);
  const base = { ...flags, canContactUsers: flags.admin && canModerate, canModerate, unread: 0 };
  if (!flags.enabled) return base;
  const [row] = await getDb().select({ total: sql<number>`coalesce(sum(${unreadCount(actor)}),0)::int` })
    .from(threads).innerJoin(members, eq(members.threadId, threads.id))
    .where(and(eq(members.userId, actor.id), eq(members.muted, false),
      gt(threads.lastSeq, members.readSeq), visibleThreads(actor)));
  return { ...base, unread: row.total };
}

async function describe(tx: Tx, actor: Actor, contact: Context, thread?: Thread) {
  const other = otherId(contact, actor);
  // A formal registration identifies its applicant. Provisioned administrators
  // are verified by their current grant, even without a signup email timestamp.
  const requireEmail = (id: string) => contact.kind === "team" || (contact.kind === "admin" && id === contact.peerId);
  const [peer] = await tx.select({
    name: users.name, active: sql<boolean>`${users.status} = 'active'`,
    emailVerified: sql<boolean>`${users.emailVerified} is not null`,
    senderVerified: requireEmail(actor.id)
      ? sql<boolean>`exists(select 1 from "user" u where u.id = ${actor.id} and u.email_verified is not null)`
      : sql<boolean>`true`,
    restricted: sql<boolean>`exists(select 1 from messaging_audit where target_id = ${actor.id} and restricted_until > now())`,
    blocked: sql<boolean>`exists(select 1 from messaging_block where user_id = ${actor.id} and blocked_id = ${other})`,
    reverse: sql<boolean>`exists(select 1 from messaging_block where user_id = ${other} and blocked_id = ${actor.id})`,
  }).from(users).where(eq(users.id, other));
  if (!peer) denied();
  const available = peer.active && (!requireEmail(other) || peer.emailVerified);
  if (!thread && !available) denied();

  const [state] = thread ? await tx.select({
    readSeq: members.readSeq, muted: members.muted, unread: unreadCount(actor),
    peerReadSeq: sql<number>`(select read_seq from messaging_member where thread_id = ${threads.id} and user_id = ${other})`,
    last: sql<string>`(select ciphertext from messaging_message where thread_id = ${threads.id} and seq = ${threads.lastSeq})`,
    replied: sql<boolean>`exists(select 1 from messaging_message where thread_id = ${threads.id} and sender_id = ${other})`,
  }).from(threads).innerJoin(members, eq(threads.id, members.threadId))
    .where(and(eq(threads.id, thread.id), eq(members.userId, actor.id))) : [];
  if (thread && !state) denied();

  const remaining = contact.kind === "team" && !contact.activeMember && !state?.replied
    ? Math.max(0, 3 - (thread?.lastSeq ?? 0)) : null;
  let reason = contact.reason;
  const flags = messagingFlags();
  if (!flags[contact.kind] || flags.readOnly) reason = "私聊暂时只读。";
  else if (!peer.senderVerified || !available || peer.reverse || peer.blocked) reason = "当前无法向对方发送消息。";
  else if (peer.restricted) reason = "你的私聊发送权限暂时受限。";
  else if (remaining === 0) reason = "等待对方回复后再继续发送。";
  return {
    id: thread?.id ?? null, kind: contact.kind, title: contact.title,
    sourceId: contact.kind === "admin" ? null : contact.registrationNo ?? contact.sourceId,
    peer: { name: peer.name, role: other === contact.peerId ? "student" : contact.kind === "team" ? "captain" : "admin" },
    canSend: contact.canSend && !reason, reason, remaining, blocked: peer.blocked, muted: state?.muted ?? false,
    unread: state?.unread ?? 0, readSeq: state?.readSeq ?? 0, peerReadSeq: state?.peerReadSeq ?? 0,
    updatedAt: (thread?.updatedAt ?? new Date()).toISOString(),
    lastText: state?.last ? readProtectedMessage(state.last).slice(0, 100) : null,
  };
}

export async function preview(actor: Actor, source: Source) {
  return getDb().transaction(async tx => {
    const { contact, thread } = await resolveTarget(tx, actor, { source });
    return { thread: await describe(tx, actor, contact, thread) };
  });
}

export async function inbox(actor: Actor, filter: { before?: string; kind?: "team" | "admin" }) {
  return getDb().transaction(async tx => {
    const [beforeId, beforeTime] = filter.before?.split("~") ?? [];
    const cursor = beforeId ? await byId(tx, actor, beforeId) : undefined;
    // Keep the original page boundary as PostgreSQL microseconds, even after a reply bumps the thread.
    // A bare UUID from older clients still uses the live timestamp.
    const timestamp = beforeTime ? sql`${beforeTime}::timestamptz`
      : sql`(select updated_at from messaging_thread where id = ${beforeId})`;
    // One bounded projection per page. Sending permissions and receipts are only
    // needed when opening a thread, never for every item in a polled inbox.
    const rows = await tx.select({
      id: threads.id, kind: threads.kind, updatedAt: threads.updatedAt, name: users.name,
      cursorTime: sql<string>`to_char(${threads.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      owner: sql<boolean>`${threads.ownerId} = ${actor.id}`,
      team: competitionTeams.name, competition: competitions.title, registration: registrations.registrationNo,
      muted: members.muted, unread: unreadCount(actor), last: messages.ciphertext,
    }).from(threads)
      .innerJoin(members, and(eq(members.threadId, threads.id), eq(members.userId, actor.id)))
      .innerJoin(users, eq(users.id, sql`case when ${threads.ownerId} = ${actor.id} then ${threads.peerId} else ${threads.ownerId} end`))
      .innerJoin(messages, and(eq(messages.threadId, threads.id), eq(messages.seq, threads.lastSeq)))
      .leftJoin(competitionTeams, and(eq(threads.kind, "team"), eq(competitionTeams.id, threads.sourceId)))
      .leftJoin(registrations, and(eq(threads.kind, "registration"), eq(registrations.id, threads.sourceId)))
      .leftJoin(competitions, eq(competitions.id, sql`coalesce(${competitionTeams.competitionId}, ${registrations.competitionId})`))
      .where(and(visibleThreads(actor),
      filter.kind === "team" ? eq(threads.kind, "team") : filter.kind === "admin" ? ne(threads.kind, "team") : undefined,
      cursor ? sql`(${threads.updatedAt},${threads.id}) < (${timestamp},${cursor.id}::uuid)` : undefined,
    )).orderBy(desc(threads.updatedAt), desc(threads.id)).limit(21);
    const items = rows.slice(0, 20).map(row => ({
      id: row.id, kind: row.kind, muted: row.muted, unread: row.unread, updatedAt: row.updatedAt.toISOString(),
      title: row.kind === "team" ? row.team + " · " + row.competition :
        row.kind === "registration" ? row.competition + " · 报名 " + row.registration : "平台管理员联系",
      peer: { name: row.name, role: row.owner ? "student" : row.kind === "team" ? "captain" : "admin" },
      lastText: readProtectedMessage(row.last).slice(0, 100),
    }));
    const last = rows[19];
    return { items, hasMore: rows.length > 20, nextCursor: rows.length > 20 ? last.id + "~" + last.cursorTime : null };
  });
}

function messageDto(row: typeof messages.$inferSelect, actor: Actor) {
  return { id: row.id, seq: row.seq, mine: row.senderId === actor.id, text: readProtectedMessage(row.ciphertext), createdAt: row.createdAt.toISOString() };
}

export async function history(actor: Actor, threadId: string, page: { after?: number; before?: number }) {
  return getDb().transaction(async tx => {
    const { contact, thread } = await resolveTarget(tx, actor, { threadId });
    const forward = page.after !== undefined;
    const rows = await tx.select().from(messages).where(and(eq(messages.threadId, threadId),
      page.before !== undefined ? lt(messages.seq, page.before) : undefined, forward ? gt(messages.seq, page.after!) : undefined,
    )).orderBy(forward ? asc(messages.seq) : desc(messages.seq)).limit(51);
    const items = rows.slice(0, 50).map(row => messageDto(row, actor));
    return { thread: await describe(tx, actor, contact, thread), items: forward ? items : items.reverse(), hasMore: rows.length > 50 };
  });
}

export async function send(actor: Actor, target: Target, text: string, clientId: string) {
  assertMessagingWritable();
  const requestRef = "source" in target ? target.source.kind + ":" + target.source.id : "thread:" + target.threadId;
  return writeMessageState(actor, async tx => {
    const initial = await resolveTarget(tx, actor, target);
    const other = otherId(initial.contact, actor);
    const fresh = await lockAccounts(tx, actor, other);
    const { contact, thread } = await resolveTarget(tx, fresh, target, true);
    if (otherId(contact, fresh) !== other || initial.contact.sourceId !== contact.sourceId) denied();

    // A retry after the third message must still return the original receipt.
    const [prior] = await tx.select().from(messages).where(and(eq(messages.senderId, actor.id), eq(messages.clientId, clientId)));
    if (prior) {
      if (prior.threadId !== thread?.id || prior.requestRef !== requestRef || readProtectedMessage(prior.ciphertext) !== text)
        conflict("发送标识已用于另一条消息。");
      return { threadId: prior.threadId, message: messageDto(prior, actor) };
    }
    const state = await describe(tx, fresh, contact, thread);
    if (!state.canSend) conflict(state.reason ?? "目前无法发送。");
    // Persisted quotas count accepted sends, never failed attempts or idempotent retries.
    const [quota] = await tx.select({
      sent: sql<number>`count(*)::int`, started: sql<number>`count(*) filter (where seq = 1)::int`,
    }).from(messages).where(and(eq(messages.senderId, actor.id),
      sql`${messages.createdAt} >= date_trunc('day', now(), 'Asia/Shanghai')`));
    if (quota.sent >= 500 || (!thread && quota.started >= 20))
      throw new MessagingError(429, "DAILY_LIMIT", "今日私聊额度已用完。");

    const { ownerId, peerId, kind, sourceId } = contact;
    const [current] = thread
      ? await tx.update(threads).set({ lastSeq: sql`${threads.lastSeq} + 1`, updatedAt: sql`clock_timestamp()` })
        .where(eq(threads.id, thread.id)).returning()
      : await tx.insert(threads).values({ kind, sourceId, ownerId, peerId, lastSeq: 1, updatedAt: sql`clock_timestamp()` }).returning();
    const threadId = current.id;
    if (!thread) await tx.insert(members).values([ownerId, peerId].map(userId => ({ threadId, userId })));
    const [message] = await tx.insert(messages).values({
      threadId, seq: current.lastSeq, senderId: actor.id, clientId, requestRef,
      ciphertext: protectMessage(text), createdAt: current.updatedAt,
    }).returning();
    if (kind !== "team" && ownerId === actor.id) {
      if (!contact.grantId) denied();
      await tx.insert(audit).values({ actorId: ownerId, grantId: contact.grantId, targetId: peerId, subjectId: message.id, action: "send" });
    }
    return { threadId, message: messageDto(message, actor) };
  });
}

export async function updateMember(actor: Actor, threadId: string, input: { seq: number } | { blocked: boolean } | { muted: boolean }) {
  await writeMessageState(actor, async tx => {
    const thread = await byId(tx, actor, threadId);
    const other = otherId(thread, actor);
    const fresh = await lockAccounts(tx, actor, other);
    if (!await checkContact(tx, fresh, thread, true)) denied();
    if ("blocked" in input) {
      if (input.blocked) await tx.insert(blocks).values({ userId: actor.id, blockedId: other }).onConflictDoNothing();
      else await tx.delete(blocks).where(and(eq(blocks.userId, actor.id), eq(blocks.blockedId, other)));
      return;
    }
    if ("seq" in input && input.seq > thread.lastSeq) conflict("已读位置超出当前会话。");
    await tx.update(members).set("seq" in input
      ? { readSeq: sql`greatest(${members.readSeq}, ${input.seq})` } : { muted: input.muted })
      .where(and(eq(members.threadId, threadId), eq(members.userId, actor.id)));
  });
}

export async function preferences(actor: Actor, teamId: string, acceptsMessages: boolean) {
  const flags = messagingFlags();
  assertMessagingWritable(flags);
  await writeMessageState(actor, async tx => {
    const fresh = await lockAccounts(tx, actor);
    if (!flags.team || !await setContactPreference(tx, fresh, teamId, acceptsMessages)) denied();
  });
}

export async function reportMessage(actor: Actor, messageId: string, reason: string) {
  await writeMessageState(actor, async tx => {
    const [message] = await tx.select({ threadId: messages.threadId }).from(messages)
      .where(and(eq(messages.id, messageId), ne(messages.senderId, actor.id)));
    if (!message) denied();
    const fresh = await lockAccounts(tx, actor);
    await resolveTarget(tx, fresh, { threadId: message.threadId }, true);
    await tx.insert(reports).values({ messageId, reporterId: actor.id,
      reasonCiphertext: protectMessage(reason, "messageReport") }).onConflictDoNothing();
  });
}

export async function pendingReports(actor: Actor) {
  return getDb().transaction(async tx => {
    if (!moderationGrant(await lockAccounts(tx, actor))) denied();
    const rows = await tx.select({ id: reports.id, reason: reports.reasonCiphertext,
      text: messages.ciphertext, createdAt: reports.createdAt }).from(reports)
      .innerJoin(messages, eq(messages.id, reports.messageId))
      .where(and(isNull(reports.action), ne(reports.reporterId, actor.id), ne(messages.senderId, actor.id)))
      .orderBy(asc(reports.createdAt), asc(reports.id)).limit(20);
    return { items: rows.map(row => ({ ...row, reason: readProtectedMessage(row.reason, "messageReport"),
      text: readProtectedMessage(row.text), createdAt: row.createdAt.toISOString() })) };
  });
}

export async function moderate(actor: Actor, id: string, action: "restrict" | "dismiss") {
  await writeMessageState(actor, async tx => {
    if (!canContactUsers(actor)) denied();
    const [report] = await tx.select({ sender: messages.senderId, reporter: reports.reporterId })
      .from(reports).innerJoin(messages, eq(messages.id, reports.messageId)).where(eq(reports.id, id));
    if (!report || report.sender === actor.id || report.reporter === actor.id) denied();
    const grant = moderationGrant(await lockAccounts(tx, actor, report.sender));
    if (!grant) denied();
    const [processed] = await tx.update(reports).set({ action }).where(and(eq(reports.id, id), isNull(reports.action))).returning();
    if (!processed) conflict("该举报已处理。");
    await tx.insert(audit).values({ actorId: actor.id, grantId: grant.id, targetId: report.sender, subjectId: id,
      action, restrictedUntil: action === "restrict" ? sql`clock_timestamp() + interval '24 hours'` : null });
  });
}
