import { and, asc, desc, eq, inArray } from "drizzle-orm";

import type {
  AdminHallOfFameEntry,
  HallOfFameAdminUpdateRequest,
  HallOfFameMilestoneCreateRequest,
} from "@/lib/contracts/hall-of-fame";
import { getAllowedPromotionTargets } from "@/lib/constants/hall-of-fame";
import { getDb } from "@/lib/db/client";
import { hallOfFameAuditLogs, hallOfFameEntries, hallOfFameMilestones, hallOfFamePhotoRequests, users } from "@/lib/db/schema";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import { deleteUploadedFile } from "@/lib/storage/upload-deletion";
import { activateHallOfFame, HallEnrollmentError } from "@/server/services/hall-of-fame-enrollment-service";

type Entry = typeof hallOfFameEntries.$inferSelect;
type History = typeof hallOfFameMilestones.$inferSelect;
type EditorInput = Partial<Omit<HallOfFameAdminUpdateRequest, "expectedRevision">>;
type AdminFilters = Partial<Pick<Entry, "level" | "memberStatus" | "status">>;

function toLevel(value: number | null) {
  return value === 1 || value === 2 || value === 3 ? value : null;
}

type PhotoRequestRow = typeof hallOfFamePhotoRequests.$inferSelect;

function toPhotoReviewStatus(entry: Entry, latest?: PhotoRequestRow) {
  if (latest) {
    return latest.status === "withdrawn" ? "unsubmitted" : latest.status;
  }
  if (entry.pendingPortraitKey) return "pending";
  if (entry.portraitKey) return "approved";
  return "unsubmitted";
}

function toAdminEntry(
  entry: Entry,
  account: { userName: string; college: string | null },
  history?: History[],
  photoReview?: { latest?: PhotoRequestRow; approved?: PhotoRequestRow },
): AdminHallOfFameEntry {
  const approved = photoReview?.approved;
  return {
    id: entry.id, userId: entry.userId, ...account, status: entry.status,
    level: toLevel(entry.level), memberStatus: entry.memberStatus,
    displayName: entry.displayName, displayGrade: entry.displayGrade,
    displayCollege: entry.displayCollege, displayMajor: entry.displayMajor,
    memberNumber: entry.memberNumber,
    honorTitle: entry.honorTitle, awardProject: entry.awardProject,
    tag: entry.tag, bio: entry.bio, adminBio: entry.adminBio, displayOrder: entry.displayOrder,
    photoStatus: entry.portraitKey ? "published" : entry.pendingPortraitKey ? "pending" : "unsubmitted",
    photoReviewStatus: toPhotoReviewStatus(entry, photoReview?.latest),
    approvedPortraitUrl: entry.status !== "active" && approved
      ? buildUploadPublicUrlFromKey(approved.photoThumbKey ?? approved.photoKey)
      : null,
    publicConsentAt: entry.publicConsentAt?.toISOString() ?? null,
    updatedAt: entry.updatedAt.toISOString(), revision: entry.revision,
    milestones: history?.map(item => ({
      id: item.id, eventType: item.eventType, fromLevel: toLevel(item.fromLevel),
      toLevel: toLevel(item.toLevel)!, achievementYear: item.achievementYear, eventYear: item.eventYear,
      reason: item.reason, createdAt: item.createdAt.toISOString(),
    })),
  };
}

function conflict(message = "记录已变化，请刷新后核对。") {
  return new HallEnrollmentError("VERSION_CONFLICT", message);
}

function blocked(message: string) {
  return new HallEnrollmentError("INVALID_STATE", message);
}

function auditState(entry: Entry) {
  return { status: entry.status, level: entry.level, memberStatus: entry.memberStatus, revision: entry.revision };
}

export async function listHallOfFameAdmin(filters: AdminFilters) {
  const db = getDb();
  const rows = await db.select({ entry: hallOfFameEntries, userName: users.name, college: users.college })
    .from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId))
    .where(and(
      filters.level != null ? eq(hallOfFameEntries.level, filters.level) : undefined,
      filters.memberStatus ? eq(hallOfFameEntries.memberStatus, filters.memberStatus) : undefined,
      filters.status ? eq(hallOfFameEntries.status, filters.status) : undefined,
    )).orderBy(asc(hallOfFameEntries.displayOrder), asc(hallOfFameEntries.id));

  const ids = rows.map(({ entry }) => entry.id);
  const latestByEntry = new Map<string, PhotoRequestRow>();
  const approvedByEntry = new Map<string, PhotoRequestRow>();
  if (ids.length) {
    const requestRows = await db.select().from(hallOfFamePhotoRequests)
      .where(inArray(hallOfFamePhotoRequests.entryId, ids))
      .orderBy(desc(hallOfFamePhotoRequests.createdAt), desc(hallOfFamePhotoRequests.id));
    for (const request of requestRows) {
      if (!latestByEntry.has(request.entryId)) latestByEntry.set(request.entryId, request);
      if (request.status === "approved" && !approvedByEntry.has(request.entryId)) {
        approvedByEntry.set(request.entryId, request);
      }
    }
  }

  return rows.map(({ entry, userName, college }) => toAdminEntry(entry, { userName, college }, undefined, {
    latest: latestByEntry.get(entry.id),
    approved: approvedByEntry.get(entry.id),
  }));
}

export async function getHallOfFameAdmin(id: string, canManage: boolean) {
  const db = getDb();
  const [row] = await db.select({ entry: hallOfFameEntries, userName: users.name, college: users.college })
    .from(hallOfFameEntries).innerJoin(users, eq(users.id, hallOfFameEntries.userId)).where(eq(hallOfFameEntries.id, id));
  if (!row) return null;
  const history = await db.select().from(hallOfFameMilestones).where(eq(hallOfFameMilestones.entryId, id))
    .orderBy(asc(hallOfFameMilestones.eventYear), asc(hallOfFameMilestones.createdAt), asc(hallOfFameMilestones.id));
  const photoRows = await db.select().from(hallOfFamePhotoRequests)
    .where(eq(hallOfFamePhotoRequests.entryId, id))
    .orderBy(desc(hallOfFamePhotoRequests.createdAt), desc(hallOfFamePhotoRequests.id));
  const latest = photoRows[0];
  const approved = photoRows.find((request) => request.status === "approved");
  const data = toAdminEntry(row.entry, { userName: row.userName, college: row.college }, history, {
    latest,
    approved,
  });
  const pending = latest?.status === "pending"
    ? latest.photoThumbKey ?? latest.photoKey
    : row.entry.pendingPortraitThumbKey ?? row.entry.pendingPortraitKey;
  if (canManage && pending) {
    data.pendingPortraitUrl = buildUploadPublicUrlFromKey(pending);
  }
  return data;
}

export async function editHallOfFameAdmin(id: string, actorId: string, input: EditorInput, expectedRevision?: number) {
  const db = getDb();
  const edits = {
    displayName: input.displayName === undefined ? undefined : sanitizePlainText(input.displayName, { allowNewline: false }).trim(),
    displayGrade: input.displayGrade == null ? input.displayGrade : sanitizePlainText(input.displayGrade, { allowNewline: false }).trim(),
    displayCollege: input.displayCollege == null ? input.displayCollege : sanitizePlainText(input.displayCollege, { allowNewline: false }).trim(),
    displayMajor: input.displayMajor == null ? input.displayMajor : sanitizePlainText(input.displayMajor, { allowNewline: false }).trim(),
    memberStatus: input.memberStatus,
    tag: input.tag === undefined ? undefined : sanitizePlainText(input.tag, { allowNewline: false }).trim(),
    bio: input.bio === undefined ? undefined : sanitizePlainText(input.bio),
    adminBio: input.adminBio == null ? input.adminBio : sanitizePlainText(input.adminBio),
    memberNumber: input.memberNumber,
    honorTitle: input.honorTitle === undefined
      ? undefined
      : input.honorTitle == null
        ? null
        : sanitizePlainText(input.honorTitle, { allowNewline: false }).trim() || null,
    awardProject: input.awardProject === undefined
      ? undefined
      : input.awardProject == null
        ? null
        : sanitizePlainText(input.awardProject, { allowNewline: false }).trim() || null,
    displayOrder: input.displayOrder,
  };
  if (edits.displayName === "") throw new HallEnrollmentError("INVALID_INPUT", "请填写有效的展示姓名。");
  const existing = await db.query.hallOfFameEntries.findFirst({ where: eq(hallOfFameEntries.id, id) });
  if (!existing) throw new HallEnrollmentError("NOT_FOUND", "条目不存在。");
  if (expectedRevision !== undefined && existing.revision !== expectedRevision) throw conflict();
  if (input.memberStatus !== undefined && existing.level === null) {
    throw blocked("请先同时补录该成员的首次等级和身份。");
  }
  if (input.status === "active" && existing.status !== "active") return activateHallOfFame(id, actorId, expectedRevision, edits);

  const nextStatus = input.status ?? existing.status;
  if (nextStatus !== existing.status && nextStatus !== "hidden") throw blocked("该状态不能通过资料编辑变更。");
  if (nextStatus !== "invited" && nextStatus !== "hidden" && !(edits.tag ?? existing.tag).trim()) {
    throw new HallEnrollmentError("INVALID_INPUT", "请填写有效的名人堂标签。");
  }
  if (expectedRevision === undefined &&
      (existing.publicConsentAt || existing.level !== null || nextStatus !== existing.status)) {
    throw new HallEnrollmentError("INVALID_INPUT", "请带上当前版本再编辑。");
  }
  return db.transaction(async (tx) => {
    const [entry] = await tx.update(hallOfFameEntries).set({
      ...edits, status: nextStatus, revision: existing.revision + 1, updatedAt: new Date(),
    }).where(and(eq(hallOfFameEntries.id, id), eq(hallOfFameEntries.revision, existing.revision),
      eq(hallOfFameEntries.status, existing.status))).returning();
    if (!entry) throw conflict();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: entry.userId, actorId, action: nextStatus === "hidden" ? "hide" : "edit",
      before: auditState(existing), after: auditState(entry),
    });
    const [account] = await tx.select({ userName: users.name, college: users.college }).from(users)
      .where(eq(users.id, entry.userId));
    return toAdminEntry(entry, account);
  });
}

export async function withdrawUnpublishedHallEntry(target: { id: string; expectedRevision: number } | { userId: string }, actorId: string) {
  const byAdmin = "id" in target;
  const where = byAdmin ? eq(hallOfFameEntries.id, target.id) : eq(hallOfFameEntries.userId, target.userId);
  const { pendingKeys, result } = await getDb().transaction(async (tx) => {
    const [entry] = await tx.select().from(hallOfFameEntries).where(where).for("update");
    if (!entry) throw new HallEnrollmentError("NOT_FOUND", "条目不存在。");
    if (byAdmin && target.expectedRevision !== entry.revision) throw conflict();
    if (entry.status === "hidden") throw blocked("该条目已撤回，不能再次撤回。");
    if (entry.status === "active" || entry.portraitKey) {
      throw blocked("该成员已公开，请使用隐藏或归档流程。");
    }
    const removedKeys = [entry.pendingPortraitKey, entry.pendingPortraitThumbKey]
      .filter((key): key is string => Boolean(key));
    // The audit log is immutable and retains an entry_id FK. Deleting even a
    // previously unrecorded invitation after writing its withdrawal audit would
    // trigger ON DELETE SET NULL, which the audit immutability trigger rejects.
    // Archive every withdrawal; preserve the identity, audit and any milestones.
    await tx.update(hallOfFameEntries).set({
      status: "hidden", publicConsentAt: null, pendingPortraitKey: null,
      pendingPortraitThumbKey: null, revision: entry.revision + 1, updatedAt: new Date(),
    }).where(eq(hallOfFameEntries.id, entry.id));
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: entry.id, entryUserId: entry.userId, actorId, action: "withdraw",
      before: auditState(entry), after: { status: "hidden", revision: entry.revision + 1 },
    });
    return { pendingKeys: removedKeys, result: undefined };
  });

  // Best-effort cleanup: the entry no longer references these private objects.
  await Promise.allSettled(pendingKeys.map((key) => deleteUploadedFile(key)));
  return result;
}

export async function addHallOfFameMilestone(id: string, actorId: string, input: HallOfFameMilestoneCreateRequest) {
  const reason = sanitizePlainText(input.reason).trim();
  if (!reason) throw new HallEnrollmentError("INVALID_INPUT", "请填写有效的入选理由。");
  return getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(hallOfFameEntries).where(eq(hallOfFameEntries.id, id)).for("update");
    if (!current) throw new HallEnrollmentError("NOT_FOUND", "条目不存在。");
    if (current.revision !== input.expectedRevision) throw conflict();
    if (current.status === "hidden") throw blocked("该条目已隐藏，不能定级或进阶。");

    if (input.eventType === "promoted") {
      if (input.fromLevel === null) {
        throw new HallEnrollmentError("INVALID_INPUT", "晋级必须指定当前等级。");
      }
      const currentLevel = toLevel(current.level);
      if (currentLevel === null) {
        throw blocked("该成员尚未定级，请先补录首次等级。");
      }
      if (input.fromLevel !== currentLevel) throw conflict("提交的当前等级与记录不一致，请刷新后核对。");
      const targets = getAllowedPromotionTargets(currentLevel);
      if (!targets.includes(input.toLevel)) {
        throw new HallEnrollmentError("INVALID_INPUT", "该等级不允许向此方向进阶。");
      }
      const [milestone] = await tx.insert(hallOfFameMilestones).values({
        entryId: id, eventType: "promoted", fromLevel: input.fromLevel, toLevel: input.toLevel,
        achievementYear: input.achievementYear, eventYear: input.eventYear, reason, createdBy: actorId,
      }).returning();
      const [entry] = await tx.update(hallOfFameEntries)
        .set({ level: input.toLevel, revision: current.revision + 1, updatedAt: new Date() })
        .where(eq(hallOfFameEntries.id, id)).returning();
      await tx.insert(hallOfFameAuditLogs).values({
        entryId: id, entryUserId: entry.userId, actorId, action: "promoted",
        before: auditState(current), after: { ...auditState(entry), milestoneId: milestone.id },
      });
      const [account] = await tx.select({ userName: users.name, college: users.college }).from(users)
        .where(eq(users.id, entry.userId));
      return toAdminEntry(entry, account, [milestone]);
    }

    if (input.fromLevel !== null) throw new HallEnrollmentError("INVALID_INPUT", "补录入选不得指定旧等级。");
    const history = await tx.select().from(hallOfFameMilestones).where(eq(hallOfFameMilestones.entryId, id)).limit(1);
    if (current.level !== null || history.length) {
      throw blocked("该条目已有等级或履历。");
    }
    if (!input.memberStatus) {
      throw new HallEnrollmentError("INVALID_INPUT", "补录旧成员等级时，请明确选择现役或荣誉身份。");
    }
    const [milestone] = await tx.insert(hallOfFameMilestones).values({
      entryId: id, eventType: "inducted", fromLevel: null, toLevel: input.toLevel,
      achievementYear: input.achievementYear, eventYear: input.eventYear, reason, createdBy: actorId,
    }).returning();
    const [entry] = await tx.update(hallOfFameEntries)
      .set({ level: input.toLevel, memberStatus: input.memberStatus, revision: current.revision + 1, updatedAt: new Date() })
      .where(eq(hallOfFameEntries.id, id)).returning();
    await tx.insert(hallOfFameAuditLogs).values({
      entryId: id, entryUserId: entry.userId, actorId, action: "inducted",
      before: auditState(current), after: { ...auditState(entry), milestoneId: milestone.id },
    });
    const [account] = await tx.select({ userName: users.name, college: users.college }).from(users)
      .where(eq(users.id, entry.userId));
    return toAdminEntry(entry, account, [milestone]);
  });
}
