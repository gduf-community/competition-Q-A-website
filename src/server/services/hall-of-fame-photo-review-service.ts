import { and, asc, desc, eq, inArray } from "drizzle-orm";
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
  return new HallEnrollmentError("NOT_FOUND", "照片申请不存在。");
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
    memberStatus: member.memberStatus,
    entryStatus: member.status,
    requestKind: row.requestKind === "rephoto" ? "rephoto" : "initial",
    reviewerName,
    previewUrl: canPreview && row.status === "pending"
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
  const hasPending = rows.some((row) => row.status === "pending");
  return {
    requests: rows.map(ownView),
    currentRevision: member?.revision,
    permissions: {
      canApply: Boolean(member?.status === "active" && member.publicConsentAt && !hasPending),
    },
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
    // 同一对照片的重复提交应幂等返回，单独上传不能替换待审照片。
    const [pending] = await tx.select().from(requests).where(and(
      eq(requests.entryId, member.id), eq(requests.status, "pending"),
    )).for("update");
    if (pending) {
      if (pending.photoKey === input.photoKey && (pending.photoThumbKey ?? null) === (input.photoThumbKey ?? null)) {
        return ownView(pending);
      }
      throw new HallEnrollmentError("DUPLICATE_PENDING_REQUEST", "已有待审核的换照申请。");
    }
    const [row] = await tx.insert(requests).values({
      entryId: member.id, applicantId: userId, expectedRevision: member.revision,
      requestKind: "rephoto",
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

function matchesInitialSubmission(member: Member, request: PhotoRequest) {
  return member.status === "candidate" && member.publicConsentAt && request.requestKind === "initial" &&
    member.pendingPortraitKey === request.photoKey && member.pendingPortraitThumbKey === request.photoThumbKey;
}

async function getPendingPhoto(id: string) {
  const [row] = await getDb().select({ request: requests, member: hallOfFameEntries }).from(requests)
    .innerJoin(hallOfFameEntries, and(eq(hallOfFameEntries.id, requests.entryId), eq(hallOfFameEntries.userId, requests.applicantId)))
    .innerJoin(users, eq(users.id, requests.applicantId))
    .where(and(eq(requests.id, id), eq(requests.status, "pending"),
      inArray(hallOfFameEntries.status, ["invited", "candidate", "active"]),
      eq(users.status, "active")));
  if (!row || (row.member.status !== "active" && !matchesInitialSubmission(row.member, row.request))) throw notFound();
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
  const action = input.action;
  const undoApprove = action === "undo_approve";
  const approved = action === "approve";
  if (undoApprove) {
    if (existing.status !== "approved") {
      throw new HallEnrollmentError("INVALID_STATE", "仅已通过的照片申请可撤销。");
    }
  } else if (existing.status !== "pending") {
    throw conflict();
  }
  const reason = action === "reject" ? sanitizePlainText(input.reason).trim() : null;
  if (reason === "") throw new HallEnrollmentError("INVALID_INPUT", "请填写有效的驳回原因。");
  // 先验证存储对象，再在事务加锁后核对申请、照片引用和成员版本。
  if (approved) await verifyHallPortrait(existing, existing.applicantId);
  return db.transaction(async tx => {
    const [account] = await tx.select({ status: users.status, name: users.name })
      .from(users).where(eq(users.id, existing.applicantId)).for("share");
    const [member] = await tx.select().from(hallOfFameEntries).where(eq(hallOfFameEntries.id, existing.entryId)).for("update");
    const [request] = await tx.select().from(requests).where(eq(requests.id, id)).for("update");
    if (!member || !request || member.userId !== request.applicantId ||
        request.photoKey !== existing.photoKey || request.photoThumbKey !== existing.photoThumbKey) throw conflict();
    const isActiveMember = member.status === "active";
    let revision = member.revision;

    if (undoApprove) {
      if (request.status !== "approved") {
        throw new HallEnrollmentError("INVALID_STATE", "仅已通过的照片申请可撤销。");
      }
      if (isActiveMember) {
        // 换照通过时已保存旧正式照片；撤销必须恢复它，避免正式照片停留在误通过的图。
        if (!request.restorePhotoKey) {
          throw new HallEnrollmentError("INVALID_STATE", "缺少原照片快照，无法撤销；请让成员重新提交换照。");
        }
        revision++;
        await tx.update(hallOfFameEntries).set({
          portraitKey: request.restorePhotoKey,
          portraitThumbKey: request.restorePhotoThumbKey,
          revision,
          updatedAt: new Date(),
        }).where(eq(hallOfFameEntries.id, member.id));
      } else {
        // 首次照片：恢复 entry 的 pending 引用，成员管理/照片申请继续按待审处理。
        await tx.update(hallOfFameEntries).set({
          pendingPortraitKey: request.photoKey,
          pendingPortraitThumbKey: request.photoThumbKey,
          updatedAt: new Date(),
        }).where(eq(hallOfFameEntries.id, member.id));
      }
      const [row] = await tx.update(requests).set({
        status: "pending",
        reviewerId: null,
        reviewComment: null,
        reviewedAt: null,
        restorePhotoKey: null,
        restorePhotoThumbKey: null,
      }).where(eq(requests.id, id)).returning();
      await tx.insert(hallOfFameAuditLogs).values({
        entryId: member.id, entryUserId: member.userId, actorId, photoRequestId: id,
        action: "photo_undo_approve",
        before: { requestStatus: request.status, revision: member.revision },
        after: { requestStatus: row.status, revision },
      });
      const [reviewer] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
      return adminView(row, member, account?.name ?? "", reviewer?.name ?? null, false);
    }

    if (!request || request.status !== "pending") throw conflict();
    // active 换照会立即替换正式照片，必须做 revision CAS；首次照片只改申请状态，
    // 成员资料的 revision 变化不影响照片审核。
    if (isActiveMember && member.revision !== (input.action === "approve" ? input.expectedRevision : member.revision)) throw conflict();
    if (approved) {
      if (account?.status !== "active") throw conflict();
      if (isActiveMember) {
        const [privacy] = await tx.select({ showAvatar: userProfiles.publicShowAvatar })
          .from(userProfiles).where(eq(userProfiles.userId, member.userId)).for("share");
        if (!member.publicConsentAt || privacy?.showAvatar === false ||
            request.expectedRevision !== member.revision) throw conflict();
        revision++;
        await tx.update(hallOfFameEntries).set({
          portraitKey: request.photoKey, portraitThumbKey: request.photoThumbKey, revision, updatedAt: new Date(),
        }).where(eq(hallOfFameEntries.id, member.id));
      } else {
        if (input.expectedRevision !== request.expectedRevision || !matchesInitialSubmission(member, request)) throw conflict();
        // 首次照片通过后清掉 entry 的 pending 引用；撤销时再从申请恢复。
        await tx.update(hallOfFameEntries).set({
          pendingPortraitKey: null, pendingPortraitThumbKey: null, updatedAt: new Date(),
        }).where(eq(hallOfFameEntries.id, member.id));
      }
    }
    const [row] = await tx.update(requests).set({
      status: approved ? "approved" : "rejected",
      reviewerId: actorId,
      reviewComment: reason,
      reviewedAt: new Date(),
      ...(approved && isActiveMember ? {
        restorePhotoKey: member.portraitKey,
        restorePhotoThumbKey: member.portraitThumbKey,
      } : {}),
    }).where(eq(requests.id, id)).returning();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: member.id, entryUserId: member.userId, actorId, photoRequestId: id, action: approved ? "photo_approve" : "photo_reject",
      before: { requestStatus: request.status, revision: member.revision }, after: { requestStatus: row.status, revision },
    });
    const [reviewer] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actorId));
    return adminView(row, member, account?.name ?? "", reviewer?.name ?? null, false);
  });
}
