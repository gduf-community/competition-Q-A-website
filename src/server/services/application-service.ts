import { createHash } from "node:crypto";
import { applicationRequestSchema, VerifiedTeamRegistrationError, type ApplicationRequest } from "@/lib/contracts/applications";
import type { SessionUser } from "@/lib/auth/session";
import {
  sanitizeOptionalText,
  sanitizePlainText,
} from "@/lib/security/text-sanitize";
import * as commands from "@/server/repositories/application-commands";
export { BulkReviewUncertainCommitError } from "@/server/repositories/application-commands";
import type { SubmitApplicationInput } from "@/server/repositories/application-commands";
import { getApplicationById, getApplicationAccessMetadataBatch } from "@/server/repositories/application-repository";
import { assertCanReviewApplications } from "@/server/permissions/competition-permissions";
import { toNextStatus } from "@/server/services/application-status-service";

function normalizeApplicationInput(input: SubmitApplicationInput): SubmitApplicationInput {
  return {
    ...input,
    applicantName: sanitizePlainText(input.applicantName, {
      allowNewline: false,
    }),
    studentId: sanitizePlainText(input.studentId, { allowNewline: false }),
    college: sanitizePlainText(input.college, { allowNewline: false }),
    major: sanitizePlainText(input.major, { allowNewline: false }),
    grade: sanitizePlainText(input.grade, { allowNewline: false }),
    phone: sanitizePlainText(input.phone, { allowNewline: false }),
    email: sanitizePlainText(input.email, { allowNewline: false }),
    selectedSubTrack:
      sanitizeOptionalText(input.selectedSubTrack, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    statement: sanitizeOptionalText(input.statement, {
      allowNewline: false,
      emptyToNull: true,
    }) ?? undefined,
    teamName:
      sanitizeOptionalText(input.teamName, {
        allowNewline: false,
        emptyToNull: true,
      }) ?? undefined,
    teamMembers: input.teamMembers?.map((member) => ({
      name: sanitizePlainText(member.name, { allowNewline: false }),
      studentId: sanitizePlainText(member.studentId, { allowNewline: false }),
      college: sanitizePlainText(member.college, { allowNewline: false }),
      major: sanitizePlainText(member.major, { allowNewline: false }),
      grade: sanitizePlainText(member.grade, { allowNewline: false }),
      phone: sanitizePlainText(member.phone, { allowNewline: false }),
      email: sanitizePlainText(member.email, { allowNewline: false }),
    })),
    advisors: input.advisors?.map((advisor) => ({
      name: sanitizePlainText(advisor.name, { allowNewline: false }),
      college: sanitizePlainText(advisor.college, { allowNewline: false }),
      major: sanitizePlainText(advisor.major, { allowNewline: false }),
      phone: sanitizePlainText(advisor.phone, { allowNewline: false }),
      email: sanitizePlainText(advisor.email, { allowNewline: false }),
    })),
  };
}

function prepareApplicationInput(input: ApplicationRequest, actor: Pick<SessionUser, "id" | "sessionVersion" | "sessionExpiresAt"> & { source?: SessionUser["source"] }, commandKey?: string) {
  if (!actor.id) throw new Error("登录会话已失效，请重新登录后重试。");
  const parsed = applicationRequestSchema.parse(input);
  if ("teamId" in parsed) {
    if (actor.source && actor.source !== "authjs") throw new VerifiedTeamRegistrationError(401, "UNAUTHENTICATED", "请重新登录后提交队伍报名。");
    if (!commandKey || !/^[A-Za-z0-9_-]{8,120}$/.test(commandKey))
      throw new VerifiedTeamRegistrationError(422, "IDEMPOTENCY_KEY_REQUIRED", "请使用有效的报名请求编号。");
    return normalizeApplicationInput({ ...parsed, applicantUserId: actor.id, sessionVersion: actor.sessionVersion, sessionExpiresAt: actor.sessionExpiresAt, commandKey,
      requestHash: createHash("sha256").update(JSON.stringify(parsed)).digest("hex"),
      applicantName: "", studentId: "", college: "", major: "", grade: "", phone: "", email: "" });
  }
  return normalizeApplicationInput({ ...parsed, applicantUserId: actor.id });
}

export async function submitApplicationService(input: ApplicationRequest, actor: Pick<SessionUser, "id" | "sessionVersion" | "sessionExpiresAt"> & { source?: SessionUser["source"] }, commandKey?: string) {
  return readCommittedApplication(await commands.submitApplication(prepareApplicationInput(input, actor, commandKey)));
}

export async function updateApplicationService(id: string, input: ApplicationRequest, actor: Pick<SessionUser, "id" | "sessionVersion" | "sessionExpiresAt"> & { source?: SessionUser["source"] }, commandKey?: string) {
  return readCommittedApplication(await commands.updateApplication(id, prepareApplicationInput(input, actor, commandKey)));
}

async function readCommittedApplication(id: string) {
  const application = await getApplicationById(id);
  if (!application) throw new Error("报名操作已完成，但读取最新记录失败。");
  return application;
}

export async function withdrawApplicationService(id: string, comment: string | undefined, actor: Pick<SessionUser, "id">) {
  if (!actor.id) throw new Error("登录会话已失效，请重新登录后重试。");
  return readCommittedApplication(await commands.withdrawApplicationByApplicant({ id, applicantUserId: actor.id,
    comment: comment ? sanitizePlainText(comment, { maxLength: 300 }) : undefined }));
}
export async function cancelApplicationService(id: string, actor: Pick<SessionUser, "id">) {
  if (!actor.id) throw new Error("登录会话已失效，请重新登录后重试。");
  return readCommittedApplication(await commands.cancelApplicationByApplicant({ id, applicantUserId: actor.id }));
}
export async function reviewApplicationService(input: commands.ReviewApplicationCommandInput) {
  return readCommittedApplication(await commands.reviewApplication({ ...input, comment: sanitizePlainText(input.comment) }));
}

export async function bulkReviewApplicationsService(
  input: Omit<commands.ReviewApplicationCommandInput, "id"> & { ids: string[] },
  metadata?: Awaited<ReturnType<typeof getApplicationAccessMetadataBatch>>,
) {
  assertCanReviewApplications(input.operator, input.competitionId);
  const rows = metadata ?? await getApplicationAccessMetadataBatch(input.ids);
  const byId = new Map(rows.map(row => [row.registrationNo, row]));
  const preflight = [...new Set(input.ids)].map(id => {
    const application = byId.get(id);
    if (!application) throw new Error(`报名记录不存在：${id}`);
    if (input.competitionId && application.competitionId !== input.competitionId) {
      throw new Error(`报名 ${id} 不属于当前筛选比赛，已拒绝批量操作`);
    }
    assertCanReviewApplications(input.operator, application.competitionId);
    toNextStatus(application.status, input.action);
    return application;
  });
  return commands.bulkReviewApplications({
    preflight, action: input.action, operator: input.operator, comment: sanitizePlainText(input.comment),
  });
}
