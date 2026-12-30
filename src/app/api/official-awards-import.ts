import { readOfficialAwardBody } from "@/app/api/official-awards-command";
import { z } from "zod";
import { awardImportInput, awardUuid, awardPageQuery, awardSourcePreview, OFFICIAL_AWARD_LIMITS as L, OfficialAwardError } from "@/lib/contracts/official-awards";
import { withApiGuard } from "@/lib/security/api-guard";
import { hasValidServiceToken } from "@/lib/security/service-auth";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { assertCanManageOfficialAwards, assertOfficialAwardWritesEnabled } from "@/server/permissions/official-awards-permissions";
import { awardSourceHash, previewOfficialAwardImport, parseOfficialAwardImport, validateAwardFile, persistOfficialAwardImport } from "@/server/services/official-awards-import-service";
import { getOfficialAwardImportPreview, previewAwardSource } from "@/server/repositories/official-awards-import-repository";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
export async function awardImportRequest(request: Request, preview: boolean) {
  if (!hasValidServiceToken(request.headers)) return jsonWithPrivateNoStore({ code: "UNTRUSTED_SERVICE", message: "服务身份无效。" }, { status: 403 });
  const response = await withApiGuard(request, {
    scope: "api:admin:official-awards:imports", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    onError(error) {
      if (error instanceof OfficialAwardError) return jsonWithPrivateNoStore({ code: error.code, message: error.message }, { status: error.status });
      if (error instanceof z.ZodError || error instanceof SyntaxError || error instanceof TypeError) return jsonWithPrivateNoStore({ code: "INVALID_INPUT", message: "请求参数或文件格式不合法。" }, { status: 400 });
      if (error instanceof Error && error.name === "RateLimitExceededError") return jsonWithPrivateNoStore({ code: "RATE_LIMITED", message: "导入过于频繁。" }, { status: 429, headers: { "Retry-After": "60" } });
      return jsonWithPrivateNoStore({ code: "AWARD_SERVICE_UNAVAILABLE", message: "导入服务暂不可用。" }, { status: 503 });
    },
  }, async ({ sessionUser }) => {
    // Scope is in the URL so authorization precedes reading even the multipart metadata/file stream.
    const searchParams = new URL(request.url).searchParams;
    if (new Set(searchParams.keys()).size !== [...searchParams.keys()].length) throw new OfficialAwardError("INVALID_INPUT", 400, "不允许重复查询参数。");
    const query = z.strictObject({ competitionId: awardUuid, cursor: preview ? awardPageQuery.shape.cursor : z.never().optional() }).parse(Object.fromEntries(searchParams));
    assertCanManageOfficialAwards(sessionUser, query.competitionId);
    if (!preview) assertOfficialAwardWritesEnabled();
    await enforceRateLimit({ namespace: preview ? "official-awards:source-preview" : "official-awards:imports", key: `${sessionUser.id}:${query.competitionId}`, limit: preview ? 30 : 10, windowMs: 60_000 });
    const idempotencyKey = preview ? null : awardUuid.parse(request.headers.get("idempotency-key"));
    const raw = await readOfficialAwardBody(request, L.bodyBytes, "导入正文超出限额。");
    const contentType = request.headers.get("content-type") ?? "";
    let metadata: unknown, file: File | undefined;
    if (/^application\/json(?:;\s*charset=utf-8)?$/i.test(contentType)) {
      metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    } else if (/^multipart\/form-data;\s*boundary=/i.test(contentType)) {
      const form = await new Response(raw, { headers: { "Content-Type": contentType } }).formData();
      if ([...form.keys()].some(k => !["metadata", "file"].includes(k)) || form.getAll("metadata").length !== 1 || form.getAll("file").length !== 1) throw new OfficialAwardError("INVALID_MULTIPART", 400, "需要唯一 metadata 和 file。");
      const value = form.get("metadata"), upload = form.get("file");
      if (typeof value !== "string" || Buffer.byteLength(value) > 32_768 || !(upload instanceof File)) throw new OfficialAwardError("INVALID_MULTIPART", 400, "上传字段不合法。");
      metadata = JSON.parse(value); file = upload;
    } else throw new OfficialAwardError("UNSUPPORTED_CONTENT_TYPE", 400, "不支持该请求格式。");
    if (metadata && typeof metadata === "object" && "rows" in metadata && Array.isArray(metadata.rows) && metadata.rows.length > L.rows) {
      throw new OfficialAwardError("ROW_LIMIT", 413, "导入超过 1000 行，请拆分批次。");
    }
    const input = awardImportInput.parse(metadata);
    if (input.competitionId !== query.competitionId) throw new OfficialAwardError("COMPETITION_MISMATCH", 400, "正文与授权比赛不一致。");
    const needsFile = ["csv", "xlsx", "reference"].includes(input.sourceKind);
    if (needsFile !== Boolean(file)) throw new OfficialAwardError("SOURCE_TYPE_MISMATCH", 422, "来源类型与上传格式不一致。");
    const bytes = file ? await validateAwardFile(file, input) : undefined;
    const sourceSha256 = awardSourceHash(bytes ?? (input.text !== undefined ? Buffer.from(input.text) : JSON.stringify(input.rows)));
    if (idempotencyKey === null) {
      const page = await previewOfficialAwardImport(input, bytes, query.cursor ?? 0);
      const duplicateBatchIds = await previewAwardSource(sessionUser, query.competitionId, sourceSha256, page.total, query.cursor ?? 0);
      return jsonWithPrivateNoStore(awardSourcePreview.parse({ ...page, duplicateBatchIds }));
    }
    const importRows = await parseOfficialAwardImport(input, bytes);
    const requestSha256 = awardSourceHash(JSON.stringify(canonical({ input, sourceSha256 })));
    const result = await persistOfficialAwardImport({ actor: sessionUser, input, idempotencyKey, sourceSha256, requestSha256, sourceBytes: bytes ?? raw, importRows });
    return jsonWithPrivateNoStore(await getOfficialAwardImportPreview(sessionUser, result.batchId), { status: result.created ? 201 : 200 });
  });
  if (!response.ok) {
    const body = await response.clone().json();
    if (!body.code) return jsonWithPrivateNoStore({ code: response.status === 401 ? "AUTH_REQUIRED" : response.status === 429 ? "RATE_LIMITED" : response.status >= 500 ? "AWARD_SERVICE_UNAVAILABLE" : "REQUEST_DENIED", message: body.message }, { status: response.status, headers: response.headers });
  }
  return response;
}
