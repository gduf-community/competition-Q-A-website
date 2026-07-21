"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isAdminRole } from "@/lib/auth/authorization";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import {
  getApplicationById,
  listApplicationsVisibleToUser,
} from "@/server/repositories/application-repository";
import { assertCanReviewApplications } from "@/server/permissions/competition-permissions";
import {
  bulkReviewApplicationsService,
  reviewApplicationService,
  submitApplicationService,
} from "@/server/services/application-service";

const MAX_TEAM_MEMBERS_PER_REQUEST = 30;

const teamMemberSchema = z.object({
  name: z.string().min(2),
  studentId: z.string().min(6),
  college: z.string().min(2),
  major: z.string().min(2),
  grade: z.string().min(1),
  phone: z.string().min(6),
  email: z.string().email(),
});

const submitSchema = z
  .object({
    competitionId: z.string().min(1),
    applicantName: z.string().min(2),
    studentId: z.string().min(6),
    college: z.string().min(2),
    major: z.string().min(2),
    grade: z.string().min(1),
    phone: z.string().min(6),
    email: z.string().email(),
    selectedSubTrack: z.string().trim().max(120).optional(),
    statement: z.string().trim().optional(),
    teamName: z.string().optional(),
    teamMembers: z.array(teamMemberSchema).max(MAX_TEAM_MEMBERS_PER_REQUEST).optional(),
    mode: z.enum(["individual", "team"]),
  })
  .superRefine((value, ctx) => {
    if (value.mode === "team") {
      if (!value.teamName?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamName"],
          message: "团队报名必须填写团队名称。",
        });
      }

      if ((value.teamMembers?.length ?? 0) < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["teamMembers"],
          message: "团队报名至少填写 1 名队员信息。",
        });
      }
      return;
    }

    if ((value.teamMembers?.length ?? 0) > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["teamMembers"],
        message: "个人报名不应包含队员信息。",
      });
    }
  });

const reviewSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["approve", "reject", "withdraw", "cancel"]),
  comment: z.string().min(1),
});

const bulkReviewSchema = z.object({
  ids: z.array(z.string().min(1)).min(1),
  action: z.enum(["approve", "reject", "withdraw", "cancel"]),
  comment: z.string().min(1),
  competitionId: z.string().optional(),
});

function assertCanReviewApplicationsBySession(sessionUser: SessionUser) {
  if (!sessionUser.id) {
    throw new Error("Please sign in before reviewing applications.");
  }

  if (!isAdminRole(sessionUser)) {
    throw new Error("Only administrators can review applications.");
  }
}

async function assertBulkReviewCompetitionScope(
  payload: z.infer<typeof bulkReviewSchema>,
  sessionUser: SessionUser,
) {
  const actor = {
    role: sessionUser.role,
    scopedCompetitionIds: sessionUser.scopedCompetitionIds,
  };

  if (payload.competitionId) {
    assertCanReviewApplications(actor, payload.competitionId);
  }

  for (const id of payload.ids) {
    const application = await getApplicationById(id);
    if (!application) {
      throw new Error(`Application not found: ${id}`);
    }
    assertCanReviewApplications(actor, application.competitionId);
  }
}

export async function submitApplicationAction(input: unknown) {
  const payload = submitSchema.parse(input);
  const sessionUser = await getSessionUser();
  if (!sessionUser.id) {
    throw new Error("请先登录后再提交报名。");
  }
  await enforceRateLimit({
    namespace: "action:applications:submit",
    key: `user:${sessionUser.id}`,
    limit: 6,
    windowMs: 60_000,
    message: "报名提交过于频繁，请稍后再试。",
  });
  const application = await submitApplicationService({
    ...payload,
    applicantUserId: sessionUser.id,
  });
  revalidatePath("/me/applications");
  revalidatePath("/admin/applications");
  return application;
}

export async function listMyApplicationsAction() {
  const sessionUser = await getSessionUser();
  if (!sessionUser.id) {
    return [];
  }
  return listApplicationsVisibleToUser({
    userId: sessionUser.id,
    email: sessionUser.email,
  });
}

export async function reviewApplicationAction(input: unknown) {
  const payload = reviewSchema.parse(input);
  const sessionUser = await getSessionUser();
  assertCanReviewApplicationsBySession(sessionUser);
  await enforceRateLimit({
    namespace: "action:applications:review",
    key: `user:${sessionUser.id}`,
    limit: 30,
    windowMs: 60_000,
    message: "审核操作过于频繁，请稍后再试。",
  });
  const application = await getApplicationById(payload.id);
  if (!application) {
    throw new Error("Application not found.");
  }
  const reviewActor = {
    role: sessionUser.role,
    scopedCompetitionIds: sessionUser.scopedCompetitionIds,
  };
  assertCanReviewApplications(reviewActor, application.competitionId);

  const next = await reviewApplicationService({
    id: payload.id,
    competitionId: application.competitionId,
    action: payload.action,
    operator: {
      userId: sessionUser.id,
      name: sessionUser.name,
      role: sessionUser.role,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
    },
    comment: payload.comment,
    currentStatus: application.status,
  });

  revalidatePath("/admin/applications");
  revalidatePath("/me/applications");
  return next;
}

export async function bulkReviewApplicationsAction(input: unknown) {
  const payload = bulkReviewSchema.parse(input);
  const sessionUser = await getSessionUser();
  assertCanReviewApplicationsBySession(sessionUser);
  await enforceRateLimit({
    namespace: "action:applications:bulk-review",
    key: `user:${sessionUser.id}`,
    limit: 10,
    windowMs: 60_000,
    message: "批量审核操作过于频繁，请稍后再试。",
  });
  await assertBulkReviewCompetitionScope(payload, sessionUser);
  const result = await bulkReviewApplicationsService({
    ...payload,
    operator: {
      userId: sessionUser.id,
      name: sessionUser.name,
      role: sessionUser.role,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
    },
  });

  revalidatePath("/admin/applications");
  revalidatePath("/me/applications");
  return result;
}
