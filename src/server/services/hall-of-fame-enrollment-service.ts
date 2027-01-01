import { readBoundedBody } from "@/lib/security/bounded-body";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import type {
  AdminHallOfFameEntry,
  HallOfFameErrorCode,
  MeHallOfFameActiveUpdate,
  MeHallOfFameEntry,
  MeHallOfFameFirstSubmission,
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

export async function getMyHallOfFame(userId: string): Promise<MeHallOfFameEntry | null> {
  const db = getDb();
  const row = await db.query.hallOfFameEntries.findFirst({
    where: eq(hallOfFameEntries.userId, userId), columns: { adminBio: false },
  });
  if (!row || row.status === "hidden") return null;
  const [inducted, latestPhotoRequest] = await Promise.all([
    db.query.hallOfFameMilestones.findFirst({
      where: and(eq(hallOfFameMilestones.entryId, row.id), eq(hallOfFameMilestones.eventType, "inducted")),
      columns: { achievementYear: true, eventYear: true, reason: true },
      orderBy: [desc(hallOfFameMilestones.createdAt), desc(hallOfFameMilestones.id)],
    }),
    db.select().from(hallOfFamePhotoRequests)
      .where(and(eq(hallOfFamePhotoRequests.entryId, row.id), currentHallPhotoRequest()))
      .orderBy(desc(hallOfFamePhotoRequests.createdAt), desc(hallOfFamePhotoRequests.id))
      .limit(1).then(([request]) => request),
  ]);
  const preview = (key: string | null) => key ? buildUploadPublicUrlFromKey(key) : null;
  return {
    id: row.id, status: row.status, tag: row.tag,
    bio: row.bio,
    level: row.level === 1 || row.level === 2 || row.level === 3 ? row.level : null,
    memberStatus: row.memberStatus, displayName: row.displayName, displayGrade: row.displayGrade,
    displayCollege: row.displayCollege, displayMajor: row.displayMajor,
    awardProject: row.awardProject,
    achievementYear: inducted?.achievementYear, eventYear: inducted?.eventYear, inductionReason: inducted?.reason,
    photoStatus: row.portraitKey ? "published" : row.pendingPortraitKey ? "pending" : "unsubmitted",
    photoReviewStatus: latestPhotoRequest
      ? latestPhotoRequest.status === "withdrawn" ? "unsubmitted" : latestPhotoRequest.status
      : row.portraitKey ? "approved" : row.pendingPortraitKey ? "pending" : "unsubmitted",
    photoReviewComment: latestPhotoRequest?.status === "rejected" ? latestPhotoRequest.reviewComment : null,
    photoReviewedAt: latestPhotoRequest?.reviewedAt?.toISOString() ?? null,
    photoRequestKind: latestPhotoRequest
      ? latestPhotoRequest.requestKind === "rephoto" ? "rephoto" : "initial"
      : undefined,
    portraitUrl: preview(row.portraitKey), portraitThumbUrl: preview(row.portraitThumbKey),
    pendingPortraitPreviewUrl: preview(row.pendingPortraitThumbKey ?? row.pendingPortraitKey),
    hasPortrait: Boolean(row.portraitKey), publicConsentAt: row.publicConsentAt?.toISOString() ?? null,
    revision: row.revision,
  };
}

export async function retireInvitationPhotos(tx: Pick<Database, "update">, id: string) {
  await tx.update(hallOfFamePhotoRequests).set({ status: "withdrawn" }).where(and(
    eq(hallOfFamePhotoRequests.entryId, id), inArray(hallOfFamePhotoRequests.status, ["pending", "approved"]),
  ));
}

export async function submitHallOfFame(
  userId: string,
  input: MeHallOfFameFirstSubmission | MeHallOfFameActiveUpdate,
) {
  const db = getDb();
  const existing = await db.query.hallOfFameEntries.findFirst({ where: eq(hallOfFameEntries.userId, userId) });
  if (!existing || existing.status === "hidden") {
    throw new HallEnrollmentError("FORBIDDEN", "仅受邀成员可填写名人堂资料。");
  }
  if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) throw conflict();
  const first = "photoKey" in input;
  if (first === (existing.status === "active")) {
    throw new HallEnrollmentError("INVALID_INPUT", first ? "正式成员请通过换照申请更换照片。" : "请先确认资料、照片及公开同意。");
  }
  const textFields = { tag: requireText(input.tag), bio: sanitizePlainText(input.bio) };
  const fields = first ? {
    displayName: requireText(input.displayName), displayGrade: requireText(input.displayGrade),
    displayCollege: requireText(input.displayCollege), displayMajor: requireText(input.displayMajor),
    pendingPortraitKey: input.photoKey, pendingPortraitThumbKey: input.photoThumbKey ?? null,
    publicConsentAt: new Date(), status: "candidate" as const,
  } : {};
  // 把文件读取放在数据库事务外，写入时仍按刚读到的成员版本做条件更新。
  if (first) await verifyHallPortrait(input, userId);
  return db.transaction(async (tx) => {
    const [entry] = await tx.update(hallOfFameEntries)
      .set({ ...textFields, ...fields, revision: existing.revision + 1, updatedAt: new Date() })
      .where(and(eq(hallOfFameEntries.id, existing.id), eq(hallOfFameEntries.userId, userId),
        eq(hallOfFameEntries.revision, existing.revision), eq(hallOfFameEntries.status, existing.status)))
      .returning();
    if (!entry) throw conflict();
    if (first) {
      // 只有本人确认且成员版本更新成功后才送审。新提交使用新申请，旧预览不能批准新照片。
      await retireInvitationPhotos(tx, entry.id);
      const [request] = await tx.insert(hallOfFamePhotoRequests).values({
        entryId: entry.id, applicantId: userId, requestKind: "initial", status: "pending",
        photoKey: input.photoKey, photoThumbKey: input.photoThumbKey ?? null, expectedRevision: entry.revision,
      }).returning({ id: hallOfFamePhotoRequests.id });
      await tx.insert(hallOfFameAuditLogs).values({
        entryId: entry.id, entryUserId: userId, actorId: userId, photoRequestId: request.id,
        action: "photo_request", after: { status: "pending", revision: entry.revision },
      });
    }
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: userId, actorId: userId,
      action: first ? "submit" : "edit_own_bio",
      before: auditState(existing),
      after: first ? { ...auditState(entry), consentScope: "hall_of_fame_public_profile" } : auditState(entry),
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

  // 两段式：使用“照片申请”中已通过的照片；只有完全没有照片申请的旧数据才回退到 pending 照片。
  const latestAnyRequest = await db.query.hallOfFamePhotoRequests.findFirst({
    where: eq(hallOfFamePhotoRequests.entryId, id),
    orderBy: [desc(hallOfFamePhotoRequests.createdAt), desc(hallOfFamePhotoRequests.id)],
  });
  const approvedPhoto = latestAnyRequest?.status === "approved" ? latestAnyRequest : null;
  if (latestAnyRequest && (!approvedPhoto || approvedPhoto.applicantId !== existing.userId ||
      approvedPhoto.requestKind !== "initial" || existing.pendingPortraitKey || existing.pendingPortraitThumbKey)) {
    throw new HallEnrollmentError("INVALID_STATE", "请先在照片申请中通过成员照片后再发布。");
  }
  const photoKey = approvedPhoto?.photoKey ?? existing.pendingPortraitKey;
  const photoThumbKey = approvedPhoto?.photoThumbKey ?? existing.pendingPortraitThumbKey;
  if (!photoKey) {
    throw new HallEnrollmentError("INVALID_STATE", "请先在照片申请中通过成员照片后再发布。");
  }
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
    const [latest] = await tx.select().from(hallOfFamePhotoRequests)
      .where(eq(hallOfFamePhotoRequests.entryId, id))
      .orderBy(desc(hallOfFamePhotoRequests.createdAt), desc(hallOfFamePhotoRequests.id)).limit(1);
    if (approvedPhoto) {
      if (latest?.id !== approvedPhoto.id || latest.status !== "approved" ||
          latest.photoKey !== photoKey || latest.photoThumbKey !== photoThumbKey ||
          current.pendingPortraitKey || current.pendingPortraitThumbKey) throw conflict();
    } else if (latest || current.pendingPortraitKey !== photoKey || current.pendingPortraitThumbKey !== photoThumbKey) {
      throw conflict();
    }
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
