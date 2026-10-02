"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { applicationSubmissionSchema } from "@/lib/contracts/applications";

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
    roles: sessionUser.roles,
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
  const payload = applicationSubmissionSchema.parse(input);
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
  }, sessionUser);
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
    roles: sessionUser.roles,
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
      roles: sessionUser.roles,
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
      roles: sessionUser.roles,
      scopedCompetitionIds: sessionUser.scopedCompetitionIds,
    },
  });

  revalidatePath("/admin/applications");
  revalidatePath("/me/applications");
  return result;
}
