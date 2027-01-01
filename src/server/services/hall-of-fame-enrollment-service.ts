import { readBoundedBody } from "@/lib/security/bounded-body";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type {
  AdminHallOfFameEntry,
  HallOfFameErrorCode,
  MeHallOfFameEntry,
  MeHallOfFameUpdateRequest,
} from "@/lib/contracts/hall-of-fame";
import { getDb, type Database } from "@/lib/db/client";
import { hallOfFameAuditLogs, hallOfFameEntries, hallOfFameMilestones, hallOfFamePhotoRequests, users } from "@/lib/db/schema";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import type { UpdateHallOfFameInput } from "@/server/repositories/hall-of-fame-repository";
import { HallPortraitError, verifyHallPortrait } from "@/server/services/hall-of-fame-portrait-service";

export class HallEnrollmentError extends Error {
  constructor(readonly code: HallOfFameErrorCode, message: string) {
    super(message);
  }
}

type Entry = typeof hallOfFameEntries.$inferSelect;

function conflict() {
  return new HallEnrollmentError("VERSION_CONFLICT", "记录已变化，请刷新后核对。");
}

function auditState(row: Entry) {
  return {
    status: row.status,
    revision: row.revision,
    publicConsentAt: row.publicConsentAt?.toISOString() ?? null,
    hasPortrait: Boolean(row.portraitKey),
  };
}

function requireText(value: string) {
  const cleaned = sanitizePlainText(value, { allowNewline: false }).trim();
  if (!cleaned) throw new HallEnrollmentError("INVALID_INPUT", "请填写完整的展示资料。");
  return cleaned;
}

export async function readEnrollmentJson(request: Request): Promise<unknown> {
  const bytes = await readBoundedBody(request, 32_768);
  if (bytes === "BODY_LIMIT") throw new HallEnrollmentError("PAYLOAD_TOO_LARGE", "名人堂资料请求过大。");
  if (typeof bytes === "string") throw new SyntaxError();
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new SyntaxError();
  }
}

/** A photo request belongs to the invitation revision at which it was opened. */
export function currentHallPhotoRequest() {
  const audit = hallOfFameAuditLogs;
  const photo = hallOfFamePhotoRequests;
  return sql`${photo.expectedRevision} >= coalesce((
    select max((${audit.after}->>'revision')::integer)
    from ${audit}
    where ${audit.entryId} = ${photo.entryId} and ${audit.action} = 'reinvite'
  ), 0)`;
}

type PhotoRequest = typeof hallOfFamePhotoRequests.$inferSelect;

// 不能把上轮申请误判为从未申请的旧数据。只有后者允许用历史待审引用发布。
async function currentPhoto(db: Pick<Database, "select">, entryId: string) {
  const photos = hallOfFamePhotoRequests;
  const [latest] = await db.select({
    request: photos, inRound: sql<boolean>`${currentHallPhotoRequest()}`,
  }).from(photos).where(eq(photos.entryId, entryId))
    .orderBy(desc(photos.createdAt), desc(photos.id)).limit(1);
  return { hasHistory: Boolean(latest), request: latest?.inRound ? latest.request : undefined };
}

// 审核通过时会清空待审引用，正式发布前由同一份申请提供照片。
export function matchesCandidatePhoto(member: Omit<Entry, "adminBio">, request: PhotoRequest) {
  if (member.status !== "candidate" || !member.publicConsentAt || !request.photoThumbKey ||
      request.entryId !== member.id || request.applicantId !== member.userId ||
      request.requestKind !== "initial" || request.expectedRevision > member.revision) return false;
  if (request.status === "approved") return !member.pendingPortraitKey && !member.pendingPortraitThumbKey;
  return request.status === "pending" && member.pendingPortraitKey === request.photoKey &&
    member.pendingPortraitThumbKey === request.photoThumbKey;
}

async function publicationPhoto(db: Pick<Database, "select">, member: Entry) {
  const { request, hasHistory } = await currentPhoto(db, member.id);
  if (!hasHistory && member.pendingPortraitKey) {
    return { requestId: null, photoKey: member.pendingPortraitKey, photoThumbKey: member.pendingPortraitThumbKey };
  }
  if (request?.status !== "approved" || !matchesCandidatePhoto(member, request)) return null;
  return { requestId: request.id, photoKey: request.photoKey, photoThumbKey: request.photoThumbKey };
}

export async function getMyHallOfFame(userId: string): Promise<MeHallOfFameEntry | null> {
  const db = getDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.userId, userId), columns: { adminBio: false },
  });
  if (!row || row.status === "hidden") return null;
  const [inducted, { request: latestPhotoRequest }] = await Promise.all([
    db.query.hallOfFameMilestones.findFirst({
      where: and(eq(hallOfFameMilestones.entryId, row.id), eq(hallOfFameMilestones.eventType, "inducted")),
      columns: { achievementYear: true, eventYear: true, reason: true },
      orderBy: [desc(hallOfFameMilestones.createdAt), desc(hallOfFameMilestones.id)],
    }),
    currentPhoto(db, row.id),
  ]);
  const retained = latestPhotoRequest && matchesCandidatePhoto(row, latestPhotoRequest) ? latestPhotoRequest : null;
  const preview = (key: string | null) => key ? buildUploadPublicUrlFromKey(key) : null;
  return {
    id: row.id, status: row.status, tag: row.tag,
    bio: row.bio,
    level: row.level === 1 || row.level === 2 || row.level === 3 ? row.level : null,
    memberStatus: row.memberStatus, displayName: row.displayName, displayGrade: row.displayGrade,
    displayCollege: row.displayCollege, displayMajor: row.displayMajor,
    awardProject: row.awardProject,
    achievementYear: inducted?.achievementYear, eventYear: inducted?.eventYear, inductionReason: inducted?.reason,
    photoStatus: row.portraitKey ? "published" : row.pendingPortraitKey || retained ? "pending" : "unsubmitted",
    photoReviewStatus: latestPhotoRequest
      ? latestPhotoRequest.status === "withdrawn" ? "unsubmitted" : latestPhotoRequest.status
      : row.portraitKey ? "approved" : row.pendingPortraitKey ? "pending" : "unsubmitted",
    photoReviewComment: latestPhotoRequest?.status === "rejected" ? latestPhotoRequest.reviewComment : null,
    photoReviewedAt: latestPhotoRequest?.reviewedAt?.toISOString() ?? null,
    photoRequestKind: latestPhotoRequest
      ? latestPhotoRequest.requestKind === "rephoto" ? "rephoto" : "initial"
      : undefined,
    portraitUrl: preview(row.portraitKey), portraitThumbUrl: preview(row.portraitThumbKey),
    pendingPortraitPreviewUrl: preview(retained?.photoThumbKey ?? row.pendingPortraitThumbKey ?? row.pendingPortraitKey),
    currentPhotoRequestId: retained?.id,
    hasPortrait: Boolean(row.portraitKey), publicConsentAt: row.publicConsentAt?.toISOString() ?? null,
    revision: row.revision,
  };
}

export async function retireInvitationPhotos(tx: Pick<Database, "update">, id: string) {
  await tx.update(hallOfFamePhotoRequests).set({ status: "withdrawn" }).where(and(
    eq(hallOfFamePhotoRequests.entryId, id), inArray(hallOfFamePhotoRequests.status, ["pending", "approved"]),
  ));
}

export async function submitHallOfFame(userId: string, input: MeHallOfFameUpdateRequest) {
  const db = getDb();
  const existing = await db.query.hallOfFameEntries.findFirst({ where: eq(hallOfFameEntries.userId, userId) });
  if (!existing || existing.status === "hidden") {
    throw new HallEnrollmentError("FORBIDDEN", "仅受邀成员可填写名人堂资料。");
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) throw conflict();

  const enrollment = "publicConsent" in input;
  if (enrollment && existing.status === "active") {
    throw new HallEnrollmentError("INVALID_INPUT", "正式成员请通过换照申请更换照片。");
  }
  if (!enrollment && existing.status !== "active") {
    throw new HallEnrollmentError("INVALID_INPUT", "请先确认资料、照片及公开同意。");
  }
  const profile = enrollment ? {
    displayName: requireText(input.displayName), displayGrade: requireText(input.displayGrade),
    displayCollege: requireText(input.displayCollege), displayMajor: requireText(input.displayMajor),
    publicConsentAt: new Date(), status: "candidate" as const,
  } : {};
  const replacement = "photoKey" in input ? input : null;
  const keepId = "keepPhotoRequestId" in input ? input.keepPhotoRequestId : null;
  // 图片解码在事务外完成。沿用时只允许客户端指定申请编号，照片引用来自数据库。
  if (replacement) await verifyHallPortrait(replacement, userId);
  return db.transaction(async (tx) => {
    if (keepId) {
      // 与审核、撤回、重邀共用成员锁。审核可以不改成员版本，不能仅凭版本判断照片是否可用。
      const [locked] = await tx.select().from(hallOfFameEntries).where(eq(hallOfFameEntries.id, existing.id)).for("update");
      if (!locked || locked.userId !== userId || locked.revision !== existing.revision) throw conflict();
      const { request } = await currentPhoto(tx, locked.id);
      if (request?.id !== keepId || !matchesCandidatePhoto(locked, request)) throw conflict();
    }
    const [entry] = await tx.update(hallOfFameEntries)
      .set({
        ...profile, tag: requireText(input.tag), bio: sanitizePlainText(input.bio),
        ...(replacement && { pendingPortraitKey: replacement.photoKey, pendingPortraitThumbKey: replacement.photoThumbKey ?? null }),
        revision: existing.revision + 1, updatedAt: new Date(),
      })
      .where(and(eq(hallOfFameEntries.id, existing.id), eq(hallOfFameEntries.userId, userId),
        eq(hallOfFameEntries.revision, existing.revision), eq(hallOfFameEntries.status, existing.status)))
      .returning();
    if (!entry) throw conflict();
    if (replacement) {
      // 只有本人确认且成员版本更新成功后才送审。新提交使用新申请，旧预览不能批准新照片。
      await retireInvitationPhotos(tx, entry.id);
      const [request] = await tx.insert(hallOfFamePhotoRequests).values({
        entryId: entry.id, applicantId: userId, requestKind: "initial", status: "pending",
        photoKey: replacement.photoKey, photoThumbKey: replacement.photoThumbKey ?? null, expectedRevision: entry.revision,
      }).returning({ id: hallOfFamePhotoRequests.id });
      await tx.insert(hallOfFameAuditLogs).values({
        entryId: entry.id, entryUserId: userId, actorId: userId, photoRequestId: request.id,
        action: "photo_request", after: { status: "pending", revision: entry.revision },
      });
    }
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: userId, actorId: userId,
      action: keepId ? "edit_candidate" : enrollment ? "submit" : "edit_own_bio", photoRequestId: keepId,
      before: auditState(existing),
      after: enrollment ? { ...auditState(entry), consentScope: "hall_of_fame_public_profile" } : auditState(entry),
    });
    return { id: entry.id, status: entry.status, revision: entry.revision };
  });
}

function requiredProfile(row: Entry) {
  return row.displayName?.trim() && row.displayGrade?.trim() && row.displayCollege?.trim() && row.displayMajor?.trim();
}

export async function activateHallOfFame(
  id: string,
  actorId: string,
  expectedRevision: number | undefined,
  edits: Omit<UpdateHallOfFameInput, "status">,
): Promise<AdminHallOfFameEntry> {
  const db = getDb();
  const existing = await db.query.hallOfFameEntries.findFirst({ where: eq(hallOfFameEntries.id, id) });
  if (!existing) throw new HallEnrollmentError("NOT_FOUND", "条目不存在。");
  if (expectedRevision !== undefined && existing.revision !== expectedRevision) throw conflict();
  if (existing.status !== "candidate" || !existing.publicConsentAt ||
      !requiredProfile(existing) || !(edits.tag ?? existing.tag).trim()) {
    throw new HallEnrollmentError("INVALID_STATE", "请由成员补齐资料、照片与公开同意后再发布。");
  }
  if (expectedRevision === undefined) throw new HallEnrollmentError("INVALID_INPUT", "请带上当前版本再发布。");

  const approved = await publicationPhoto(db, existing);
  if (!approved) {
    throw new HallEnrollmentError("INVALID_STATE", "请先在照片申请中通过成员照片后再发布。");
  }
  const { photoKey, photoThumbKey } = approved;
  try {
    await verifyHallPortrait({ photoKey, photoThumbKey }, existing.userId);
  } catch (error) {
    if (error instanceof HallPortraitError && error.status === 400) {
      throw new HallEnrollmentError("INVALID_STATE", "待审照片已不可用，请由本人重新上传。");
    }
    throw error;
  }
  return db.transaction(async (tx) => {
    const [account] = await tx.select({ status: users.status, name: users.name, college: users.college })
      .from(users).where(eq(users.id, existing.userId)).for("share");
    if (account?.status !== "active") throw new HallEnrollmentError("INVALID_STATE", "该账号已失效，无法发布。");
    const [current] = await tx.select().from(hallOfFameEntries).where(eq(hallOfFameEntries.id, id)).for("update");
    if (!current || current.revision !== expectedRevision || current.status !== "candidate" ||
        !current.publicConsentAt || !requiredProfile(current) || !(edits.tag ?? current.tag).trim()) throw conflict();
    const locked = await publicationPhoto(tx, current);
    if (!locked || locked.requestId !== approved.requestId ||
        locked.photoKey !== photoKey || locked.photoThumbKey !== photoThumbKey) throw conflict();
    const [entry] = await tx.update(hallOfFameEntries).set({
      ...edits, status: "active", portraitKey: photoKey, portraitThumbKey: photoThumbKey,
      pendingPortraitKey: null, pendingPortraitThumbKey: null, revision: current.revision + 1, updatedAt: new Date(),
    }).where(and(eq(hallOfFameEntries.id, id), eq(hallOfFameEntries.revision, expectedRevision))).returning();
    if (!entry) throw conflict();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: id, entryUserId: entry.userId, actorId, action: "activate",
      before: auditState(current), after: auditState(entry),
    });
    return {
      id: entry.id, userId: entry.userId, userName: account.name, college: account.college,
      tag: entry.tag, bio: entry.bio, adminBio: entry.adminBio, status: entry.status,
      level: entry.level === 1 || entry.level === 2 || entry.level === 3 ? entry.level : null,
      memberStatus: entry.memberStatus, displayName: entry.displayName, displayGrade: entry.displayGrade,
      displayCollege: entry.displayCollege, displayMajor: entry.displayMajor,
      memberNumber: entry.memberNumber,
      awardProject: entry.awardProject,
      photoStatus: "published", publicConsentAt: entry.publicConsentAt?.toISOString() ?? null,
      displayOrder: entry.displayOrder, revision: entry.revision, updatedAt: entry.updatedAt.toISOString(),
    };
  });
}
