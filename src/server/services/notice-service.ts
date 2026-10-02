import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { competitions } from "@/lib/db/schema";
import { hasGlobalDashboardScope, isContentManagerRole } from "@/lib/auth/authorization";
import { sanitizePlainText } from "@/lib/security/text-sanitize";
import { normalizeRichTextContent, reportUnreferencedRichText, storeRichTextContent } from "@/lib/storage/rich-text";
import { assertCanEditCompetitionContent, type PermissionActor } from "@/server/permissions/competition-permissions";
import { createNoticeRecord, updateNoticeRecord, deleteNoticeRecord, getNoticeById, getNoticeWriteState,
  type NoticeWriteInput, type NoticeUpdateInput } from "@/server/repositories/notice-repository";

export class NoticeMutationError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}
type NoticeActor = PermissionActor & { id?: string };

function assertScope(actor: NoticeActor, competitionId: string | null) {
  if (!isContentManagerRole(actor)) throw new NoticeMutationError("当前角色无权管理通知", 403);
  if (!competitionId) {
    if (!hasGlobalDashboardScope(actor)) throw new NoticeMutationError("当前角色无权管理全站通知", 403);
  } else {
    try { assertCanEditCompetitionContent(actor, competitionId); }
    catch (error) { throw new NoticeMutationError(error instanceof Error ? error.message : "Forbidden.", 403); }
  }
}

async function assertCompetitionExists(id: string | null) {
  if (id && !await getDb().query.competitions.findFirst({ columns: { id: true }, where: eq(competitions.id, id) })) {
    throw new NoticeMutationError("比赛不存在", 404);
  }
}

function clean(input: NoticeUpdateInput) {
  const title = input.title === undefined ? undefined : sanitizePlainText(input.title, { allowNewline: false });
  const content = input.content === undefined ? undefined : normalizeRichTextContent(input.content);
  if (title !== undefined && (title.length < 2 || title.length > 255)) throw new NoticeMutationError("通知标题不合法", 400);
  if (content && !content.plainText) throw new NoticeMutationError("通知内容不能为空", 400);
  return { ...input, title, content: content?.html };
}

export async function createNoticeService(input: NoticeWriteInput, actor: NoticeActor) {
  assertScope(actor, input.competitionId);
  getDb();
  await assertCompetitionExists(input.competitionId);
  const value = clean(input), id = randomUUID();
  const content = await storeRichTextContent({ entityType: "notice", entityId: id, fieldName: "content", html: value.content });
  try { await createNoticeRecord(id, { ...input, title: value.title!, content }, actor.id); }
  catch (error) { reportUnreferencedRichText(content); throw error; }
  return getNoticeById(id);
}

export async function updateNoticeService(id: string, input: NoticeUpdateInput, actor: NoticeActor) {
  const current = await getNoticeWriteState(id);
  if (!current) throw new NoticeMutationError("Notice not found.", 404);
  assertScope(actor, current.competitionId);
  const target = input.competitionId === undefined ? current.competitionId : input.competitionId;
  assertScope(actor, target);
  await assertCompetitionExists(target);
  const value = clean(input);
  const content = value.content === undefined ? undefined : await storeRichTextContent({
    entityType: "notice", entityId: id, fieldName: "content", html: value.content,
  });
  try {
    if (!await updateNoticeRecord(id, current.version, { ...value, content }, actor.id)) {
      throw new NoticeMutationError("通知已被修改，请刷新后重试", 409);
    }
  } catch (error) { reportUnreferencedRichText(content); throw error; }
  return getNoticeById(id);
}

export async function deleteNoticeService(id: string, actor: NoticeActor) {
  const current = await getNoticeWriteState(id);
  if (!current) throw new NoticeMutationError("Notice not found.", 404);
  assertScope(actor, current.competitionId);
  if (!await deleteNoticeRecord(id, current.version)) throw new NoticeMutationError("通知已被修改，请刷新后重试", 409);
}
