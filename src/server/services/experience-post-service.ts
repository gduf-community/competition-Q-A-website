import { randomUUID } from "node:crypto";
import { isSuperAdminRole } from "@/lib/auth/authorization";
import { getDb } from "@/lib/db/client";
import type { UserRole } from "@/lib/types";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { storeRichTextContent, reportUnreferencedRichText } from "@/lib/storage/rich-text";
import { createExperiencePostRecord, updateExperiencePostRecord, getExperienceWriteState, getMyExperiencePost,
  type CreateExperiencePostInput, type UpdateExperiencePostInput } from "@/server/repositories/experience-post-repository";

export class ExperienceConflictError extends Error {}

export async function createExperiencePost(userId: string, input: CreateExperiencePostInput, actor: { role: UserRole; roles?: UserRole[] }) {
  if (!isSuperAdminRole(actor)) throw new Error("Forbidden.");
  getDb();
  const id = randomUUID();
  const content = await storeRichTextContent({ entityType: "experience_post", entityId: id, fieldName: "content", html: input.content });
  try {
    await createExperiencePostRecord(id, userId, { ...input, title: sanitizePlainText(input.title, { allowNewline: false }), content });
  } catch (error) {
    reportUnreferencedRichText(content);
    throw error;
  }
  const created = await getMyExperiencePost(userId, id);
  if (!created) throw new Error("创建后的文章不存在。");
  return created;
}

export async function updateExperiencePost(userId: string, id: string, input: UpdateExperiencePostInput) {
  const current = await getExperienceWriteState(userId, id);
  if (!current) throw new Error("文章不存在。");
  if (current.status !== "draft" && current.status !== "offline") throw new ExperienceConflictError("仅草稿或已下线的文章可编辑。");
  const content = input.content === undefined ? undefined : await storeRichTextContent({
    entityType: "experience_post", entityId: id, fieldName: "content", html: input.content,
  });
  try {
    if (!await updateExperiencePostRecord(userId, id, current.version, {
      ...input, title: input.title === undefined ? undefined : sanitizePlainText(input.title, { allowNewline: false }), content,
    })) throw new ExperienceConflictError("文章已变更，请刷新后重试。");
  } catch (error) {
    reportUnreferencedRichText(content);
    throw error;
  }
  const updated = await getMyExperiencePost(userId, id);
  if (!updated) throw new Error("更新后的文章不存在。");
  return updated;
}
