import { randomUUID, createHash } from "node:crypto";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import sharp from "sharp";
import { clubsData } from "@/lib/data/clubs";
import { getDb } from "@/lib/db/client";
import { sanitizeOptionalText, sanitizePlainText } from "@/lib/security/text-sanitize";
import { normalizeRichTextContent, storeRichTextContent, reportUnreferencedRichText } from "@/lib/storage/rich-text";
import { parseUploadStorageKey, sanitizeSegment } from "@/lib/storage/storage-key";
import { readUploadedFile } from "@/lib/storage/storage-driver";
import { assertUploadAllowedForScope } from "@/lib/storage/upload-policy";
import { assertFileContentMatchesExtension } from "@/lib/storage/file-security";
import { createClubContentSchema, getUpdateClubContentSchema, clubContentCommandSchema, assertMergedActivityTimeWindow, assertMergedRecruitmentTimeWindow } from "@/lib/validation/club-content-schema";
import { buildClubPermissionActor, assertCanEditContent, assertCanManageClubContent, assertCanManageClubAdmins, assertCanArchiveClubContent, assertCanReviewClubContent, type ClubPermissionActor } from "@/server/permissions/club-permissions";
import { ClubNotFoundError, ClubValidationError, ClubStatusConflictError, ClubForbiddenError } from "@/server/errors/club-errors";
import { bindClubAdmin, createClubContentRecord, updateClubContentRecord, changeClubContentStatusRecord, getClubContentWriteState, getClubContentById,
  type CreateClubContentInput, type UpdateClubContentInput, type OperationMeta } from "@/server/repositories/club-repository";

export async function updateClubAdminAssignment(actor: ClubPermissionActor, userId: string, command: { clubSlug: string; action: "grant" | "revoke"; expectedAssignmentId: string | null; expiresAt?: string | null }, meta: OperationMeta = {}) {
  actor = await currentClubActor(actor.userId);
  assertCanManageClubAdmins(actor);
  return bindClubAdmin(command.clubSlug, userId, actor.userId, { ...meta, operatorId: actor.userId }, command);
}

async function currentClubActor(userId: string) {
  const current = await resolveCurrentSessionUser(userId);
  if (!current) throw new ClubForbiddenError();
  return buildClubPermissionActor(current);
}

async function storeClubBody(input: Parameters<typeof storeRichTextContent>[0]) {
  let stored: Awaited<ReturnType<typeof storeRichTextContent>> | undefined;
  try {
    stored = await storeRichTextContent(input);
    if (stored.storageKey && !(await readUploadedFile(stored.storageKey)).equals(Buffer.from(stored.html))) throw new Error("Body readback mismatch");
    return stored;
  } catch {
    reportUnreferencedRichText(stored);
    throw new ClubValidationError("正文存储暂不可用，原内容已保留。", "STORAGE_UNAVAILABLE", 503, "content");
  }
}

export async function validateClubImage(reference: string | null | undefined, clubSlug: string) {
  if (!reference?.trim()) throw new ClubValidationError("必须上传封面。", "COVER_REQUIRED", 422, "coverImage");
  let key = reference.trim().replace(/^\/(?!api\/)/, "");
  if (/^(?:\/?api\/uploads\?|https?:\/\/)/.test(key)) {
    let url: URL;
    try { url = new URL(key.startsWith("api/") ? "/" + key : key, "https://local.invalid"); }
    catch { throw new ClubValidationError("图片地址无效。", "COVER_ASSET_INVALID", 422, "coverImage"); }
    if (url.pathname !== "/api/uploads" || url.searchParams.size !== 1 || !url.searchParams.has("key") || url.hash || url.username || url.password) throw new ClubValidationError("图片必须来自社团上传。", "COVER_ASSET_FORBIDDEN", 422, "coverImage");
    key = url.searchParams.get("key")!;
  }
  const parsed = parseUploadStorageKey(key);
  if (!parsed || parsed.scope !== "club" || parsed.bucket !== sanitizeSegment(clubSlug) || parsed.visibility !== "public") throw new ClubValidationError("图片不属于该社团。", "COVER_ASSET_FORBIDDEN", 403, "coverImage");
  let bytes: Buffer;
  try { bytes = await readUploadedFile(parsed.storageKey); }
  catch (error) {
    const code = (error as { code?: string; name?: string }).code ?? (error as { name?: string }).name;
    if (code === "ENOENT" || code === "NoSuchKey" || code === "NotFound") throw new ClubValidationError("图片对象不存在，请重新上传。", "COVER_ASSET_NOT_FOUND", 422, "coverImage");
    throw new ClubValidationError("图片存储暂不可用，请稍后重试。", "STORAGE_UNAVAILABLE", 503, "coverImage");
  }
  try {
    assertUploadAllowedForScope("club", parsed.fileName, bytes.length);
    assertFileContentMatchesExtension(parsed.fileName, bytes);
    await sharp(bytes, { limitInputPixels: 40_000_000 }).stats();
  } catch { throw new ClubValidationError("图片格式或内容无效，请重新上传。", "COVER_ASSET_INVALID", 422, "coverImage"); }
  return `/api/uploads?key=${encodeURIComponent(parsed.storageKey)}`;
}

async function validateClubMedia(clubSlug: string, value: UpdateClubContentInput, cover: string | null | undefined) {
  const canonicalCover = await validateClubImage(cover, clubSlug);
  for (const image of value.coverImages ?? []) await validateClubImage(image, clubSlug);
  if (value.content !== undefined) {
    for (const match of normalizeRichTextContent(value.content).html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)) await validateClubImage(match[1].replace(/&amp;/g, "&"), clubSlug);
  }
  return canonicalCover;
}

export async function createClubContent(actor: ClubPermissionActor, input: CreateClubContentInput, meta: OperationMeta = {}) {
  actor = await currentClubActor(actor.userId);
  assertCanManageClubContent(actor, input.clubSlug);
  if (!clubsData.some(club => club.id === input.clubSlug)) throw new ClubNotFoundError("社团不存在。");
  const body = { ...input };
  delete (body as Partial<CreateClubContentInput>).clubSlug;
  delete body.creationHash;
  const value = createClubContentSchema.parse(body);
  value.coverImage = await validateClubMedia(input.clubSlug, value, value.coverImage);
  getDb();
  const id = value.commandId ?? randomUUID();
  const creationHash = createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const previous = await getClubContentWriteState(id);
  if (previous) {
    if (previous.authorId !== actor.userId || previous.clubSlug !== input.clubSlug || previous.creationHash !== creationHash) throw new ClubStatusConflictError("创建命令已被使用，请刷新后重试。");
    const replay = await getClubContentById(id);
    if (!replay || replay.revision !== 1 || replay.status !== "draft") throw new ClubStatusConflictError("创建后的内容已改变，请读取最新版后核对；当前输入已保留。");
    return replay;
  }
  const content = await storeClubBody({ entityType: "club_content", entityId: id, fieldName: "content", html: value.content });
  try {
    return await createClubContentRecord(id, actor.userId, {
      ...value, creationHash, clubSlug: input.clubSlug, title: sanitizePlainText(value.title, { allowNewline: false }), content,
    }, meta);
  } catch (error) {
    reportUnreferencedRichText(content);
    const duplicate = await getClubContentWriteState(id);
    if (duplicate?.authorId === actor.userId && duplicate.clubSlug === input.clubSlug && duplicate.creationHash === creationHash) {
      const replay = await getClubContentById(id);
      if (!replay || replay.revision !== 1 || replay.status !== "draft") throw new ClubStatusConflictError("创建后的内容已改变，请读取最新版后核对；当前输入已保留。");
      return replay;
    }
    throw error;
  }
}

export async function updateClubContent(id: string, actor: ClubPermissionActor, clubSlug: string, input: unknown, meta: OperationMeta = {}) {
  actor = await currentClubActor(actor.userId);
  const current = await getClubContentWriteState(id);
  if (!current) throw new ClubNotFoundError("内容不存在。");
  assertCanEditContent(actor, current, clubSlug);
  const value = getUpdateClubContentSchema(current.contentType).parse(input) as UpdateClubContentInput;
  if (value.expectedRevision !== current.revision) throw new ClubStatusConflictError();
  if (current.contentType === "activity") assertMergedActivityTimeWindow(current, value);
  if (current.contentType === "recruitment") assertMergedRecruitmentTimeWindow(current, value);
  const existingBody = value.content === undefined ? (await getClubContentById(id))?.content : value.content;
  value.coverImage = await validateClubMedia(clubSlug, { ...value, coverImages: value.coverImages ?? current.coverImagesJson, content: existingBody }, value.coverImage === undefined ? current.coverImage : value.coverImage);
  const content = value.content === undefined ? undefined : await storeClubBody({
    entityType: "club_content", entityId: id, fieldName: "content", html: value.content,
  });
  try {
    return await updateClubContentRecord(id, current, actor.userId, {
      ...value, title: value.title === undefined ? undefined : sanitizePlainText(value.title, { allowNewline: false }), content,
      eventLocation: value.eventLocation === undefined ? undefined : sanitizeOptionalText(value.eventLocation, { allowNewline: false }),
    }, meta);
  } catch (error) {
    reportUnreferencedRichText(content);
    throw error;
  }
}

export async function executeClubContentAction(id: string, actor: ClubPermissionActor, clubSlug: string, action: "publish" | "offline" | "delete" | "archive", input: unknown, meta: OperationMeta = {}) {
  actor = await currentClubActor(actor.userId);
  if (action === "archive") assertCanArchiveClubContent(actor);
  else if (action === "offline" && !actor.scopedClubSlugs.includes(clubSlug)) assertCanReviewClubContent(actor);
  else assertCanManageClubContent(actor, clubSlug);
  const current = await getClubContentWriteState(id);
  if (!current) throw new ClubNotFoundError("内容不存在。");
  if (current.clubSlug !== clubSlug) throw new ClubForbiddenError("内容不属于该社团。");
  const { expectedRevision } = clubContentCommandSchema.parse(input);
  if (action === "publish") {
    await validateClubImage(current.coverImage, clubSlug);
    for (const image of current.coverImagesJson) await validateClubImage(image, clubSlug);
    const hydrated = await getClubContentById(id);
    await validateClubMedia(clubSlug, { content: hydrated?.content }, current.coverImage);
  }
  return changeClubContentStatusRecord(id, clubSlug, expectedRevision, action, actor.userId, meta);
}
