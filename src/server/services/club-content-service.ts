import { randomUUID } from "node:crypto";
import { clubsData } from "@/lib/data/clubs";
import { getDb } from "@/lib/db/client";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { storeRichTextContent, reportUnreferencedRichText } from "@/lib/storage/rich-text";
import { createClubContentSchema, getUpdateClubContentSchema, assertMergedActivityTimeWindow, assertMergedRecruitmentTimeWindow } from "@/lib/validation/club-content-schema";
import { assertCanEditContent, assertCanManageClubContent, assertCanManageClubAdmins, type ClubPermissionActor } from "@/server/permissions/club-permissions";
import { ClubNotFoundError } from "@/server/errors/club-errors";
import { bindClubAdmin, createClubContentRecord, updateClubContentRecord, getClubContentWriteState, getClubContentById,
  type CreateClubContentInput, type UpdateClubContentInput, type OperationMeta } from "@/server/repositories/club-repository";

export async function updateClubAdminAssignment(actor: ClubPermissionActor, userId: string, command: { clubSlug: string; action: "grant" | "revoke"; expectedAssignmentId: string | null; expiresAt?: string | null }, meta: OperationMeta = {}) {
  assertCanManageClubAdmins(actor);
  await bindClubAdmin(command.clubSlug, userId, actor.userId, { ...meta, operatorId: actor.userId }, command);
}

export async function createClubContent(actor: ClubPermissionActor, input: CreateClubContentInput, meta: OperationMeta = {}) {
  assertCanManageClubContent(actor, input.clubSlug);
  if (!clubsData.some(club => club.id === input.clubSlug)) throw new ClubNotFoundError("社团不存在。");
  const value = createClubContentSchema.parse(input);
  getDb();
  const id = randomUUID();
  const content = await storeRichTextContent({ entityType: "club_content", entityId: id, fieldName: "content", html: value.content });
  try {
    await createClubContentRecord(id, actor.userId, {
      ...value, clubSlug: input.clubSlug, title: sanitizePlainText(value.title, { allowNewline: false }), content,
    }, meta);
  } catch (error) {
    reportUnreferencedRichText(content);
    throw error;
  }
  const created = await getClubContentById(id);
  if (!created) throw new ClubNotFoundError("创建后的内容不存在。");
  return created;
}

export async function updateClubContent(id: string, actor: ClubPermissionActor, clubSlug: string, input: unknown, meta: OperationMeta = {}) {
  const current = await getClubContentWriteState(id);
  if (!current) throw new ClubNotFoundError("内容不存在。");
  assertCanEditContent(actor, current, clubSlug);
  const value = getUpdateClubContentSchema(current.contentType).parse(input) as UpdateClubContentInput;
  if (current.contentType === "activity") assertMergedActivityTimeWindow(current, value);
  if (current.contentType === "recruitment") assertMergedRecruitmentTimeWindow(current, value);
  const content = value.content === undefined ? undefined : await storeRichTextContent({
    entityType: "club_content", entityId: id, fieldName: "content", html: value.content,
  });
  try {
    await updateClubContentRecord(id, current.version, actor.userId, {
      ...value, title: value.title === undefined ? undefined : sanitizePlainText(value.title, { allowNewline: false }), content,
      eventLocation: value.eventLocation === undefined ? undefined : sanitizeOptionalText(value.eventLocation, { allowNewline: false }),
    }, meta);
  } catch (error) {
    reportUnreferencedRichText(content);
    throw error;
  }
  const updated = await getClubContentById(id);
  if (!updated) throw new ClubNotFoundError("更新后的内容不存在。");
  return updated;
}
