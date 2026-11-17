import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type {
  AdminHallOfFamePhotoRequest,
  HallOfFamePhotoReviewRequest,
  MeHallOfFamePhotoRequest,
  MeHallOfFamePhotoRequestCreate,
} from "@/lib/contracts/hall-of-fame";
import { getDb } from "@/lib/db/client";
import { hallOfFameAuditLogs, hallOfFameEntries, hallOfFamePhotoRequests, userProfiles, users } from "@/lib/db/schema";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { HallEnrollmentError } from "@/server/services/hall-of-fame-enrollment-service";
import { HallPortraitError, verifyHallPortrait } from "@/server/services/hall-of-fame-portrait-service";
import { resolvePublicAssetUrls } from "@/server/services/public-asset-service";
import { readPrivateUploadService } from "@/server/services/upload-download-service";

const requests = hallOfFamePhotoRequests;
type PhotoRequest = typeof requests.$inferSelect;
type Member = typeof hallOfFameEntries.$inferSelect;
const reviewers = alias(users, "hall_photo_reviewer");

function notFound() {
  return new HallEnrollmentError("NOT_FOUND", "换照申请不存在。");
}

function conflict() {
  return new HallEnrollmentError("VERSION_CONFLICT", "申请或成员资料已变化，请刷新后核对。");
}

function ownView(row: PhotoRequest): MeHallOfFamePhotoRequest {
  return {
    id: row.id, status: row.status, expectedRevision: row.expectedRevision,
    createdAt: row.createdAt.toISOString(), reviewedAt: row.reviewedAt?.toISOString() ?? null,
    rejectionReason: row.status === "rejected" ? row.reviewComment : null,
  };
}

function adminView(row: PhotoRequest, member: Member, name: string, reviewerName: string | null, canPreview: boolean): AdminHallOfFamePhotoRequest {
  return {
    ...ownView(row), entryId: member.id, userId: row.applicantId, expectedRevision: row.expectedRevision,
    memberName: member.displayName ?? name,
    level: member.level === 1 || member.level === 2 || member.level === 3 ? member.level : null,
    memberStatus: member.memberStatus, reviewerName,
    previewUrl: canPreview && row.status === "pending" && member.status === "active" && member.publicConsentAt
      ? `/api/admin/hall-of-fame/photo-requests/${row.id}/preview` : null,
  };
}

export async function listMyHallPhotoRequests(userId: string) {
  const db = getDb();
  const [member, rows] = await Promise.all([
    db.query.hallOfFameEntries.findFirst({ where: eq(hallOfFameEntries.userId, userId) }),
    db.select().from(requests).where(eq(requests.applicantId, userId))
      .orderBy(desc(requests.createdAt), asc(requests.id)).limit(100),
  ]);
  return {
    requests: rows.map(ownView),
    currentRevision: member?.revision,
    permissions: { canApply: Boolean(member?.status === "active" && member.publicConsentAt) },
  };
}

export async function submitHallPhotoRequest(userId: string, input: MeHallOfFamePhotoRequestCreate) {
  const db = getDb();
  const filter = eq(hallOfFameEntries.userId, userId);
  const existing = await db.query.hallOfFameEntries.findFirst({ where: filter });
  if (existing?.status !== "active" || !existing.publicConsentAt) {
    throw new HallEnrollmentError("FORBIDDEN", "只有已公开且同意展示的成员可申请换照。");
  }
  if (existing.revision !== input.expectedRevision) throw conflict();
  if (existing.portraitKey === input.photoKey) throw new HallEnrollmentError("INVALID_INPUT", "请提供一张新照片。");
  await verifyHallPortrait(input, userId);
  return db.transaction(async tx => {
    const [account] = await tx.select({ status: users.status }).from(users).where(eq(users.id, userId)).for("share");
    if (account?.status !== "active") throw new HallEnrollmentError("FORBIDDEN", "该账号当前不能提交申请。");
    const [member] = await tx.select().from(hallOfFameEntries).where(filter).for("update");
    if (member?.status !== "active" || !member.publicConsentAt || member.revision !== input.expectedRevision) throw conflict();
    const [row] = await tx.insert(requests).values({
      entryId: member.id, applicantId: userId, expectedRevision: member.revision,
      photoKey: input.photoKey, photoThumbKey: input.photoThumbKey ?? null,
    }).onConflictDoNothing().returning();
    if (!row) throw new HallEnrollmentError("DUPLICATE_PENDING_REQUEST", "已有待审核的换照申请。");
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: member.id, entryUserId: userId, actorId: userId, photoRequestId: row.id, action: "photo_request",
      after: { status: row.status, revision: member.revision },
    });
    return ownView(row);
  });
}

export async function withdrawHallPhotoRequest(id: string, userId: string) {
  const db = getDb();
  const filter = and(eq(requests.id, id), eq(requests.applicantId, userId));
  const [existing] = await db.select({ entryId: requests.entryId }).from(requests).where(filter);
  if (!existing) throw notFound();
  await db.transaction(async tx => {
    await tx.select({ id: hallOfFameEntries.id }).from(hallOfFameEntries).where(eq(hallOfFameEntries.id, existing.entryId)).for("update");
    const [row] = await tx.update(requests).set({ status: "withdrawn" })
      .where(and(filter, eq(requests.status, "pending"))).returning();
    if (!row) throw conflict();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: row.entryId, entryUserId: userId, actorId: userId, photoRequestId: id, action: "photo_withdraw",
      before: { status: "pending" }, after: { status: row.status },
    });
  });
}

export async function listHallPhotoReviews(status: PhotoRequest["status"] | undefined, page: number, pageSize: number, canManage: boolean) {
  const db = getDb();
  const filter = status ? eq(requests.status, status) : undefined;
  const [total, rows] = await Promise.all([
    db.$count(requests, filter),
    db.select({ request: requests, member: hallOfFameEntries, name: users.name, reviewerName: reviewers.name })
      .from(requests).innerJoin(hallOfFameEntries, eq(requests.entryId, hallOfFameEntries.id))
      .innerJoin(users, eq(requests.applicantId, users.id))
      .leftJoin(reviewers, eq(requests.reviewerId, reviewers.id))
      .where(filter).orderBy(desc(requests.createdAt), asc(requests.id)).limit(pageSize).offset((page - 1) * pageSize),
  ]);
  const currentPhotos = canManage ? await resolvePublicAssetUrls(rows.map(({ member }) => ({
    portraitUrl: member.portraitKey, portraitThumbUrl: member.portraitThumbKey,
  }))) : [];
  return {
    data: rows.map(({ request, member, name, reviewerName }, index) => ({
      ...adminView(request, member, name, reviewerName, canManage),
      currentPortraitUrl: currentPhotos[index]?.portraitUrl ?? null,
      currentPortraitThumbUrl: currentPhotos[index]?.portraitThumbUrl ?? null,
    })),
    page, pageSize, total, permissions: { canManage, canViewPreview: canManage },
  };
}

async function getPendingPhoto(id: string) {
  const [row] = await getDb().select({ request: requests }).from(requests)
    .innerJoin(hallOfFameEntries, and(eq(hallOfFameEntries.id, requests.entryId), eq(hallOfFameEntries.userId, requests.applicantId)))
    .innerJoin(users, eq(users.id, requests.applicantId))
    .where(and(eq(requests.id, id), eq(requests.status, "pending"), eq(hallOfFameEntries.status, "active"),
      eq(users.status, "active"), isNotNull(hallOfFameEntries.publicConsentAt)));
  if (!row) throw notFound();
  return row.request;
}

export async function readHallPhotoPreview(id: string) {
  const row = await getPendingPhoto(id);
  try {
    await verifyHallPortrait(row, row.applicantId);
  } catch (error) {
    if (error instanceof HallPortraitError && error.status === 400) throw notFound();
    throw error;
  }
  const photo = await readPrivateUploadService(row.photoThumbKey ?? row.photoKey);
  if (!photo) throw notFound();
  const latest = await getPendingPhoto(id);
  if (latest.photoKey !== row.photoKey || latest.photoThumbKey !== row.photoThumbKey) throw notFound();
  return photo;
}

export async function reviewHallPhotoRequest(id: string, actorId: string, input: HallOfFamePhotoReviewRequest) {
  const db = getDb();
  const existing = await db.query.hallOfFamePhotoRequests.findFirst({ where: eq(requests.id, id) });
  if (!existing) throw notFound();
  const approved = input.action === "approve";
  if (existing.status !== "pending" || (approved && existing.expectedRevision !== input.expectedRevision)) throw conflict();
  const reason = input.action === "reject" ? sanitizePlainText(input.reason).trim() : null;
  if (reason === "") throw new HallEnrollmentError("INVALID_INPUT", "请填写有效的驳回原因。");
  // 先验证存储对象，再在事务加锁后核对申请、照片引用和成员版本。
  if (approved) await verifyHallPortrait(existing, existing.applicantId);
  return db.transaction(async tx => {
    const [account] = await tx.select({ status: users.status, name: users.name })
      .from(users).where(eq(users.id, existing.applicantId)).for("share");
    const [member] = await tx.select().from(hallOfFameEntries).where(eq(hallOfFameEntries.id, existing.entryId)).for("update");
    const [request] = await tx.select().from(requests).where(eq(requests.id, id)).for("update");
    if (!member || !request || request.status !== "pending" || member.userId !== request.applicantId ||
        member.revision !== input.expectedRevision || request.photoKey !== existing.photoKey ||
        request.photoThumbKey !== existing.photoThumbKey) throw conflict();
    let revision = member.revision;
    if (approved) {
      const [privacy] = await tx.select({ showAvatar: userProfiles.publicShowAvatar })
        .from(userProfiles).where(eq(userProfiles.userId, member.userId)).for("share");
      if (account?.status !== "active" || member.status !== "active" || !member.publicConsentAt ||
          privacy?.showAvatar === false || request.expectedRevision !== member.revision) throw conflict();
      revision++;
      await tx.update(hallOfFameEntries).set({
        portraitKey: request.photoKey, portraitThumbKey: request.photoThumbKey, revision, updatedAt: new Date(),
      }).where(eq(hallOfFameEntries.id, member.id));
    }
    const [row] = await tx.update(requests).set({
      status: approved ? "approved" : "rejected", reviewerId: actorId, reviewComment: reason, reviewedAt: new Date(),
    }).where(eq(requests.id, id)).returning();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: member.id, entryUserId: member.userId, actorId, photoRequestId: id, action: approved ? "photo_approve" : "photo_reject",
      before: { requestStatus: request.status, revision: member.revision }, after: { requestStatus: row.status, revision },
    });
    const [reviewer] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
    return adminView(row, member, account?.name ?? "", reviewer?.name ?? null, false);
  });
}
