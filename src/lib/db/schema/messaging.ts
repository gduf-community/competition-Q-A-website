import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "./users";

const userRef = (name: string) => uuid(name).notNull().references(() => users.id, { onDelete: "cascade" });
const created = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const messageThreads = pgTable("messaging_thread", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind", { enum: ["team", "registration", "admin", "site"] }).notNull(),
  sourceId: uuid("source_id").notNull(), ownerId: userRef("owner_id"), peerId: userRef("peer_id"),
  lastSeq: integer("last_seq").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique().on(t.kind, t.sourceId, t.ownerId, t.peerId),
  index("messaging_owner_idx").on(t.ownerId, t.updatedAt, t.id),
  index("messaging_peer_idx").on(t.peerId, t.updatedAt, t.id),
  check("messaging_thread_check", sql`${t.ownerId} <> ${t.peerId} and ${t.lastSeq} >= 0 and ${t.kind} in ('team','registration','admin','site') and (${t.kind} <> 'site' or ${t.sourceId} = ${t.ownerId})`),
]);

const threadRef = () => uuid("thread_id").notNull().references(() => messageThreads.id, { onDelete: "cascade" });

export const messageMembers = pgTable("messaging_member", {
  threadId: threadRef(), userId: userRef("user_id"), readSeq: integer("read_seq").default(0).notNull(),
  muted: boolean("muted").default(false).notNull(),
}, t => [primaryKey({ columns: [t.threadId, t.userId] }), index("messaging_inbox_idx").on(t.userId, t.threadId),
  check("messaging_member_read_seq_check", sql`${t.readSeq} >= 0`)]);

export const messages = pgTable("messaging_message", {
  id: uuid("id").primaryKey().defaultRandom(), threadId: threadRef(), seq: integer("seq").notNull(),
  senderId: userRef("sender_id"), clientId: uuid("client_id").notNull(),
  requestRef: text("request_ref").notNull(), ciphertext: text("ciphertext").notNull(), createdAt: created(),
}, t => [unique().on(t.threadId, t.seq), unique().on(t.senderId, t.clientId),
  index("messaging_sender_time_idx").on(t.senderId, t.createdAt), check("messaging_message_seq_check", sql`${t.seq} > 0`)]);

export const messageBlocks = pgTable("messaging_block", {
  userId: userRef("user_id"), blockedId: userRef("blocked_id"),
}, t => [primaryKey({ columns: [t.userId, t.blockedId] }), check("messaging_block_check", sql`${t.userId} <> ${t.blockedId}`)]);

export const messageReports = pgTable("messaging_report", {
  id: uuid("id").primaryKey().defaultRandom(),
  messageId: uuid("message_id").notNull().references(() => messages.id, { onDelete: "cascade" }),
  reporterId: userRef("reporter_id"), reasonCiphertext: text("reason_ciphertext").notNull(),
  createdAt: created(), action: text("action", { enum: ["restrict", "dismiss"] }),
}, t => [unique().on(t.messageId, t.reporterId),
  index("messaging_pending_idx").on(t.createdAt, t.id).where(sql`${t.action} is null`),
  check("messaging_report_action_check", sql`${t.action} in ('restrict','dismiss')`)]);

export const messageAudit = pgTable("messaging_audit", {
  id: uuid("id").primaryKey().defaultRandom(), actorId: uuid("actor_id").notNull(), grantId: uuid("grant_id").notNull(),
  targetId: uuid("target_id").notNull(), subjectId: uuid("subject_id").notNull(),
  action: text("action", { enum: ["send", "dismiss", "restrict"] }).notNull(),
  restrictedUntil: timestamp("restricted_until", { withTimezone: true }), createdAt: created(),
}, t => [index("messaging_restriction_idx").on(t.targetId, t.restrictedUntil).where(sql`${t.restrictedUntil} is not null`),
  check("messaging_audit_action_check", sql`${t.action} in ('send','restrict','dismiss')`)]);
