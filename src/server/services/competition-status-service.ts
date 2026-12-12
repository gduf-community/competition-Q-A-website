import { recordCompetitionRegistrationHistory, type RegistrationHistoryEdit } from "@/server/repositories/competition-registration-history";
import { isCompetitionRegistrationAvailable } from "@/lib/competition-status";
import { randomUUID } from "node:crypto";
import { getCompetitionById, createCompetitionRecord, updateCompetitionInTransaction, type CompetitionTransaction, type CompetitionUpdateInput, type CompetitionWriteInput } from "@/server/repositories/competition-repository";
import { storeRichTextContent, reportUnreferencedRichText } from "@/lib/storage/rich-text";
import { and, eq, inArray, getTableColumns, sql } from "drizzle-orm";

import type { CompetitionStatus, UserRole } from "@/lib/types";
import { hasRole } from "@/lib/auth/authorization";
import { getDb } from "@/lib/db/client";
import {
  competitionStatusLogs,
  competitions,
  registrationForms,
  registrations,
  registrationAuditLogs,
} from "@/lib/db/schema";
import { assertCanManageCompetitions } from "@/server/permissions/competition-permissions";

// Archiving also cancels withdrawn records; this differs from duplicate protection.
const ARCHIVABLE_REGISTRATION_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "withdrawn",
] as const;

export class CompetitionStatusConflictError extends Error {}

const competitionTransitions: Record<CompetitionStatus, CompetitionStatus[]> = {
  draft: ["upcoming", "archived", "previous_recording"],
  upcoming: ["draft", "registration_open", "archived"],
  registration_open: ["in_progress", "finished", "archived"],
  in_progress: ["finished"],
  finished: ["archived", "previous_recording"],
  previous_recording: ["archived"],
  archived: [],
};

export function assertCompetitionTransition(
  from: CompetitionStatus,
  to: CompetitionStatus,
) {
  if (!competitionTransitions[from].includes(to)) {
    throw new CompetitionStatusConflictError(`非法比赛状态流转: ${from} -> ${to}`);
  }
}

interface ChangeCompetitionStatusInput {
  competitionId: string;
  toStatus: CompetitionStatus;
  registrationHistory?: RegistrationHistoryEdit;
  reason: string;
  operator: {
    userId?: string;
    role: UserRole;
    roles?: UserRole[];
    scopedCompetitionIds?: string[];
  };
}

async function changeCompetitionStatusInTransaction(
  tx: CompetitionTransaction,
  input: ChangeCompetitionStatusInput,
) {
  const db = tx;

  assertCanManageCompetitions(
    {
      role: input.operator.role,
      roles: input.operator.roles,
      scopedCompetitionIds: input.operator.scopedCompetitionIds,
    },
    input.competitionId,
  );

  const [current] = await db.select().from(competitions)
    .where(eq(competitions.id, input.competitionId)).limit(1).for("update");
  if (!current) {
    throw new Error("Competition not found.");
  }

  assertCompetitionTransition(current.status, input.toStatus);

  const reason = input.reason.trim();
  if (!reason) {
    throw new CompetitionStatusConflictError("比赛状态变更必须填写原因");
  }

  const registrationForm = await db.query.registrationForms.findFirst({
    where: eq(registrationForms.competitionId, input.competitionId),
  });
  const now = new Date();

  if (current.status === "draft" && input.toStatus === "upcoming") {
    if (
      !current.title.trim() ||
      !current.category.trim() ||
      !current.summary.trim() ||
      !current.department.trim()
    ) {
      throw new CompetitionStatusConflictError("比赛基础信息不完整，不能发布为即将开始");
    }
    if (!registrationForm) {
      throw new CompetitionStatusConflictError("比赛缺少报名表单，不能发布");
    }
  }

  if (current.status === "upcoming" && input.toStatus === "draft") {
    const existingRegistration = await db.query.registrations.findFirst({
      where: eq(registrations.competitionId, input.competitionId),
    });
    if (existingRegistration) {
      throw new CompetitionStatusConflictError("已有报名记录的比赛不能退回草稿");
    }
  }

  if (current.status === "upcoming" && input.toStatus === "registration_open") {
    if (!registrationForm) {
      throw new CompetitionStatusConflictError("比赛缺少有效报名表单，不能开启报名");
    }
    if (current.registrationStartAt && now < current.registrationStartAt) {
      throw new CompetitionStatusConflictError("尚未到报名开始时间");
    }
    if (current.registrationEndAt && now >= current.registrationEndAt) {
      throw new CompetitionStatusConflictError("报名截止时间已过，不能开启报名");
    }
  }

  if (
    current.status === "registration_open" &&
    (input.toStatus === "in_progress" || input.toStatus === "finished") &&
    current.registrationEndAt &&
    now < current.registrationEndAt
  ) {
    throw new CompetitionStatusConflictError("报名尚未截止，不能进入下一比赛阶段");
  }

  if (
    current.status === "registration_open" &&
    input.toStatus === "archived" &&
    !hasRole(input.operator, "super_admin")
  ) {
    throw new CompetitionStatusConflictError("仅 super_admin 可执行比赛异常终止");
  }

  {
    await tx
      .update(competitions)
      .set({
        status: input.toStatus,
        updatedAt: new Date(),
      })
      .where(eq(competitions.id, input.competitionId));

    await recordCompetitionRegistrationHistory(tx, {
      competition: current, operatorUserId: input.operator.userId, reason, now,
      becamePublic: current.status !== "finished" && isCompetitionRegistrationAvailable(input.toStatus),
      newEpisode: current.status === "finished" && input.toStatus === "previous_recording",
      edit: input.registrationHistory,
    });
    await tx.insert(competitionStatusLogs).values({
      createdAt: now,
      competitionId: input.competitionId,
      fromStatus: current.status,
      toStatus: input.toStatus,
      operatorUserId: input.operator.userId ?? null,
      operatorRole:
        input.operator.role === "student_user"
          ? "competition_admin"
          : input.operator.role,
      reason,
    });

    if (current.status === "registration_open" && input.toStatus === "archived") {
      const activeRegistrations = await tx
        .select({
          id: registrations.id,
          status: registrations.status,
          revisionNo: registrations.revisionNo,
        })
        .from(registrations)
        .where(
          and(
            eq(registrations.competitionId, input.competitionId),
            inArray(registrations.status, [...ARCHIVABLE_REGISTRATION_STATUSES]),
          ),
        ).for("update");

      if (activeRegistrations.length > 0) {
        await tx
          .update(registrations)
          .set({
            status: "cancelled",
            latestReviewComment: reason,
            lastReviewedAt: new Date(),
            lastReviewedBy: input.operator.userId ?? null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(registrations.competitionId, input.competitionId),
              inArray(registrations.status, [...ARCHIVABLE_REGISTRATION_STATUSES]),
            ),
          );

        await tx.insert(registrationAuditLogs).values(
          activeRegistrations.map((item) => ({
            registrationId: item.id,
            revisionNo: item.revisionNo,
            createdAt: now,
            fromStatus: item.status,
            toStatus: "cancelled" as const,
            action: "system_cancel" as const,
            operatorUserId: input.operator.userId ?? null,
            operatorRole:
              input.operator.role === "student_user"
                ? "competition_admin"
                : input.operator.role,
            comment: reason,
          })),
        );
      }
    }
  }

  return {
    competitionId: input.competitionId,
    fromStatus: current.status,
    toStatus: input.toStatus,
  };
}

export async function changeCompetitionStatusService(input: ChangeCompetitionStatusInput) {
  return getDb().transaction(tx => changeCompetitionStatusInTransaction(tx, input));
}

export async function updateCompetitionService(input: {
  competitionId: string;
  changes: CompetitionUpdateInput;
  toStatus?: CompetitionStatus;
  registrationHistory?: RegistrationHistoryEdit;
  reason?: string;
  operator: ChangeCompetitionStatusInput["operator"];
}) {
  assertCanManageCompetitions(input.operator, input.competitionId);
  const [before] = await getDb().select({ ...getTableColumns(competitions), version: sql<string>`xmin::text` })
    .from(competitions).where(eq(competitions.id, input.competitionId));
  if (!before) throw new CompetitionStatusConflictError("比赛不存在");
  if (input.toStatus && input.toStatus !== before.status) assertCompetitionTransition(before.status, input.toStatus);
  const description = input.changes.description === undefined ? undefined : await storeRichTextContent({
    entityType: "competition", entityId: input.competitionId, fieldName: "description", html: input.changes.description,
  });
  try { await getDb().transaction(async tx => {
    const [current] = await tx.select({ ...getTableColumns(competitions), version: sql<string>`xmin::text` }).from(competitions)
      .where(eq(competitions.id, input.competitionId)).limit(1).for("update");
    if (!current) throw new CompetitionStatusConflictError("比赛不存在");
    if (current.version !== before.version) throw new CompetitionStatusConflictError("比赛已被修改，请刷新后重试");
    if ((input.changes.registrationStartAt !== undefined || input.changes.registrationEndAt !== undefined) &&
        (!current.registrationStartAt || !current.registrationEndAt || current.registrationStartAt < current.registrationEndAt)) {
      // Preserve even the first observed legacy schedule before replacing it.
      await recordCompetitionRegistrationHistory(tx, { competition: current, operatorUserId: input.operator.userId, reason: "变更前观察到的窗口" });
    }
    if (Object.values(input.changes).some(value => value !== undefined)) {
      await updateCompetitionInTransaction(tx, input.competitionId, { ...input.changes, description });
    }
    if (input.toStatus && input.toStatus !== current.status) {
      await changeCompetitionStatusInTransaction(tx, {
        competitionId: input.competitionId, toStatus: input.toStatus,
        reason: input.reason ?? "Status updated by admin.", operator: input.operator, registrationHistory: input.registrationHistory,
      });
    } else if (input.registrationHistory || input.changes.registrationStartAt !== undefined || input.changes.registrationEndAt !== undefined) {
      const { registrationStartAt, registrationEndAt } = input.changes;
      await recordCompetitionRegistrationHistory(tx, {
        competition: { id: current.id,
          registrationStartAt: registrationStartAt === undefined ? current.registrationStartAt : registrationStartAt,
          registrationEndAt: registrationEndAt === undefined ? current.registrationEndAt : registrationEndAt },
        operatorUserId: input.operator.userId, reason: input.reason?.trim() || "管理员调整报名窗口", edit: input.registrationHistory,
      });
    }
  }); } catch (error) { reportUnreferencedRichText(description); throw error; }
  const competition = await getCompetitionById(input.competitionId);
  if (!competition) throw new Error("比赛已更新，但读取最新记录失败。");
  return competition;
}

export async function createCompetitionService(input: CompetitionWriteInput, operator: ChangeCompetitionStatusInput["operator"]) {
  assertCanManageCompetitions(operator);
  // Resolve configuration before object I/O, and allocate the final identity before INSERT.
  getDb();
  const id = randomUUID();
  const description = input.description === undefined ? undefined : await storeRichTextContent({
    entityType: "competition", entityId: id, fieldName: "description", html: input.description,
  });
  try { await createCompetitionRecord(id, { ...input, createdBy: operator.userId, description }); }
  catch (error) { reportUnreferencedRichText(description); throw error; }
  const competition = await getCompetitionById(id);
  if (!competition) throw new Error("Competition created, but fetch failed.");
  return competition;
}
