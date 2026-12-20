import { assertCompetitionRegistrationWindow } from "@/lib/registration-policy";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { resolveRichTextContent, storeRichTextContent } from "@/lib/storage/rich-text";
import { resolveLocalFilePath } from "@/lib/storage/local-storage";
import { readS3File } from "@/lib/storage/s3-storage";
import { buildUploadPublicUrlFromKey } from "@/lib/storage/public-url";
import { sanitizeRichTextImageSrc } from "@/lib/security/html-sanitize";
import { uploadFilesService } from "@/server/services/upload-service";
import sharp from "sharp";
import { resolveClientIpFromHeaders } from "@/lib/security/ip-utils";
import { hasValidServiceToken } from "@/lib/security/service-auth";
import { APPLICATION_JSON_LIMIT, readApplicationJson } from "@/lib/security/application-json";

test("application JSON rejects oversized declared/chunked UTF-8 input and releases the body", async () => {
  const exact = JSON.stringify("x".repeat(APPLICATION_JSON_LIMIT - 2));
  assert.equal(Buffer.byteLength(exact), APPLICATION_JSON_LIMIT);
  assert.equal((await readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body: exact })) as string).length, APPLICATION_JSON_LIMIT - 2);
  const unicode = { value: "中文🙂" };
  assert.deepEqual(await readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body: JSON.stringify(unicode) })), unicode);
  const unicodeOverflow = JSON.stringify("中".repeat(Math.floor(APPLICATION_JSON_LIMIT / 3)));
  assert.ok(unicodeOverflow.length < APPLICATION_JSON_LIMIT && Buffer.byteLength(unicodeOverflow) > APPLICATION_JSON_LIMIT);
  const unicodeResponse = await readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body: unicodeOverflow }));
  assert.ok(unicodeResponse instanceof Response);
  assert.equal(unicodeResponse.status, 413);
  for (const declared of [String(APPLICATION_JSON_LIMIT + 1), "0", undefined]) {
    let cancelled = false;
    let bytes = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { const chunk = new Uint8Array(32 * 1024).fill(32); bytes += chunk.length; controller.enqueue(chunk); },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 });
    const request = new Request("https://fixture.invalid", { method: "POST", headers: declared ? { "content-length": declared } : {}, body: stream, duplex: "half" } as RequestInit);
    const response = await readApplicationJson(request);
    assert.ok(response instanceof Response);
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal((await response.json()).code, "BODY_LIMIT");
    assert.ok(cancelled);
    assert.equal(request.body?.locked, false);
    assert.ok(bytes <= APPLICATION_JSON_LIMIT + 32 * 1024);
  }
});

test("application JSON stops aborted streams without accepting a partial body or a withdrawal fallback", { timeout: 1000 }, async () => {
  for (const abortBeforeRead of [true, false]) {
    const controller = new AbortController();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(stream) { stream.enqueue(new TextEncoder().encode('{"value":1}')); },
      cancel() { cancelled = true; },
    });
    const request = new Request("https://fixture.invalid", {
      method: "POST", body, signal: controller.signal, duplex: "half",
    } as RequestInit);
    if (abortBeforeRead) controller.abort();
    const pending = readApplicationJson(request, "报名", "empty-object");
    if (!abortBeforeRead) {
      await new Promise(resolve => setImmediate(resolve));
      controller.abort();
    }
    const response = await pending;
    assert.ok(response instanceof Response);
    assert.equal(response.status, 408);
    assert.equal((await response.json()).code, "REQUEST_ABORTED");
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(cancelled, true);
    assert.equal(request.body?.locked, false);
  }
});

test("application JSON rejects unreadable, truncated and invalid UTF-8 input before withdrawal fallback", async () => {
  const request = (body: BodyInit, length?: string) => new Request("https://fixture.invalid", {
    method: "POST", body, duplex: "half", headers: length ? { "content-length": length } : {},
  } as RequestInit);
  const consumed = request("{}");
  await consumed.text();
  const broken = request(new ReadableStream({ pull(controller) { controller.error(new SyntaxError("private stream failure")); } }));
  for (const input of [consumed, broken, request('{"comment":', "32"), request(Uint8Array.of(34, 255, 34))]) {
    const alreadyLocked = input.body?.locked;
    const result = await readApplicationJson(input, "报名", "empty-object");
    assert.ok(result instanceof Response);
    assert.equal(result.status, 400);
    assert.match(result.headers.get("cache-control") ?? "", /private.*no-store/);
    assert.doesNotMatch(await result.text(), /private stream failure/);
    assert.equal(input.body?.locked, alreadyLocked);
  }
});

test("application JSON bounds cancellation time even when upstream cleanup never completes", { timeout: 1500 }, async () => {
  for (const declared of [true, false]) {
    let cancelled = 0;
    const body = new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(APPLICATION_JSON_LIMIT + 1)); },
      cancel() { cancelled++; return new Promise<void>(() => {}); },
    });
    const input = new Request("https://fixture.invalid", {
      method: "POST", body, duplex: "half", headers: declared ? { "content-length": String(APPLICATION_JSON_LIMIT + 1) } : {},
    } as RequestInit);
    const response = await readApplicationJson(input);
    assert.ok(response instanceof Response);
    assert.equal(response.status, 413);
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
  }
});

test("application JSON keeps malformed-body semantics without swallowing an oversized withdrawal", async () => {
  for (const body of [undefined, "broken"]) {
    await assert.rejects(readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body })), SyntaxError);
    assert.deepEqual(await readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body }), "报名", "empty-object"), {});
  }
  const oversized = await readApplicationJson(new Request("https://fixture.invalid", { method: "POST", body: " ".repeat(APPLICATION_JSON_LIMIT + 1) }), "报名", "empty-object");
  assert.ok(oversized instanceof Response);
  assert.equal(oversized.status, 413);
});

test("service authentication fails closed and accepts only the configured Bearer credential", () => {
  const token = "a".repeat(64);
  for (const authorization of ["", "Bearer attacker", "Basic " + token, "Bearer " + "b".repeat(64), "Bearer " + token + " extra"]) {
    assert.equal(hasValidServiceToken(new Headers({ authorization }), token), false);
  }
  const headers = new Headers({ authorization: "Bearer " + token, "x-forwarded-host": "forged.invalid" });
  assert.equal(hasValidServiceToken(headers, token), true);
  for (const configured of ["", "short", "g".repeat(64)]) assert.equal(hasValidServiceToken(headers, configured), false);
});

import { createCsrfToken, CSRF_COOKIE_NAME, CSRF_HEADER_NAME, isValidCsrfPair } from "@/lib/security/csrf";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { normalizePublicAttachmentStorageKey } from "@/lib/contracts/public-attachment";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { assertUploadAllowedForScope, MAX_CLUB_FILE_SIZE_BYTES } from "@/lib/storage/upload-policy";
import { toNextStatus } from "@/server/services/application-status-service";

test("legacy absolute rich text image references normalize locally without external fetching", () => {
  const key="uploads/public/club/synthetic/cover.png";
  assert.equal(sanitizeRichTextImageSrc("https://legacy.example.invalid/api/uploads?key="+encodeURIComponent(key)), buildUploadPublicUrlFromKey(key));
  for(const value of ["https://external.example.invalid/picture.png", "https://user:pass@legacy.example.invalid/api/uploads?key="+key, "/api/uploads?key="+key+"&extra=1", "/api/uploads?key=uploads/public/club/synthetic/../file.png"]) assert.equal(sanitizeRichTextImageSrc(value),null);
});

test("configured S3 prefix roundtrips rich text and preserves legacy fallback and ownership", async t => {
  const configuration = { UPLOAD_STORAGE_DRIVER: "s3", S3_OBJECT_PREFIX: " School Files ", S3_BUCKET: "synthetic-bucket", S3_REGION: "us-east-1", S3_ACCESS_KEY_ID: "synthetic-access", S3_SECRET_ACCESS_KEY: "synthetic-secret" };
  const previous = Object.keys(configuration).map(name => process.env[name]);
  t.after(() => Object.keys(configuration).forEach((name, index) => { if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]; }));
  Object.assign(process.env, configuration);
  const objects = new Map<string, Buffer>();
  let corruptRead = false;
  const send = t.mock.method(S3Client.prototype, "send", async (command: unknown) => {
    if (command instanceof PutObjectCommand) {
      assert.equal(command.input.Bucket, "synthetic-bucket");
      objects.set(command.input.Key!, Buffer.from(command.input.Body as Uint8Array));
      return { $metadata: {} };
    }
    assert.ok(command instanceof GetObjectCommand);
    assert.equal(command.input.Bucket, "synthetic-bucket");
    const body = objects.get(command.input.Key!);
    if (!body) throw new Error("Synthetic object unavailable");
    return { $metadata: {}, Body: Readable.from([corruptRead ? Buffer.from("broken") : body]) };
  });
  t.mock.method(console, "error", () => undefined);
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } }).png().toBuffer();
  const upload = { scope: "club" as const, competitionId: "synthetic-club", files: [new File([new Uint8Array(image)], "cover.png", { type: "image/png" })] };
  const [cover] = await uploadFilesService(upload);
  assert.equal(sanitizeRichTextImageSrc(cover.publicUrl), cover.publicUrl);
  assert.deepEqual(await readS3File(cover.storageKey), image);
  corruptRead = true;
  await assert.rejects(uploadFilesService(upload), /read-back mismatch/);
  corruptRead = false;
  const beforeInvalid = send.mock.callCount();
  await assert.rejects(uploadFilesService({ ...upload, files: [new File([new Uint8Array(image.subarray(0, 8))], "cover.png")] }));
  assert.equal(send.mock.callCount(), beforeInvalid, "Undecodable images must fail before object writes");
  for (const entityType of ["notice", "competition", "experience_post", "club", "club_content"] as const) {
    const input = { entityType, entityId: "resource-1" };
    const saved = await storeRichTextContent({ ...input, fieldName: "content", html: "<p>Saved content</p>" });
    assert.ok(saved.storageKey?.startsWith(`school-files/private/rich_text/${entityType}-resource-1/`));
    const key = saved.storageKey!;
    assert.equal(parseUploadStorageKey(key)?.bucket, `${entityType}-resource-1`);
    assert.equal(buildUploadPublicUrlFromKey(key), `/api/uploads?key=${encodeURIComponent(key)}`);
    assert.equal(await resolveRichTextContent({ ...input, storageKey: key, fallbackPlainText: "Old content" }), "<p>Saved content</p>");
    const calls = send.mock.callCount();
    await assert.rejects(resolveRichTextContent({ ...input, entityId: "other-resource", storageKey: key, fallbackPlainText: "Old content" }), /does not belong/);
    assert.equal(send.mock.callCount(), calls, "Cross-resource references must fail before storage I/O");
    objects.delete(key);
    assert.equal(await resolveRichTextContent({ ...input, storageKey: key, fallbackPlainText: "Old content & text" }), "<p>Old content &amp; text</p>");
  }
  for (const key of ["uploads/private/rich_text/notice-resource-1/old.html", "uploads/rich_text/notice-resource-1/old.html"]) {
    objects.set(key, Buffer.from("<p>Legacy content</p>"));
    assert.equal(await resolveRichTextContent({ entityType: "notice", entityId: "resource-1", storageKey: key }), "<p>Legacy content</p>");
    objects.delete(key);
    assert.equal(await resolveRichTextContent({ entityType: "notice", entityId: "resource-1", storageKey: key, fallbackPlainText: "Legacy text" }), "<p>Legacy text</p>");
  }
  for (const key of ["unknown/private/rich_text/notice-resource-1/file.html", "school-files/private/rich_text/../file.html", "school-files/private/rich_text/notice-resource-1/%2e%2e"]) {
    assert.equal(parseUploadStorageKey(key), null);
    await assert.rejects(readS3File(key), /Invalid S3 storage key/);
  }
  await assert.rejects(resolveRichTextContent({ entityType: "notice", entityId: "resource-1", storageKey: "school-files/public/rich_text/notice-resource-1/file.html" }), /does not belong/);
  assert.throws(() => resolveLocalFilePath("school-files/private/rich_text/notice-resource-1/file.html"), /Invalid local storage key/);
});

function writeRequest(origin: string, cookieToken?: string, headerToken?: string) {
  const headers = new Headers({ origin });
  if (cookieToken) headers.set("cookie", `${CSRF_COOKIE_NAME}=${cookieToken}`);
  if (headerToken) headers.set(CSRF_HEADER_NAME, headerToken);
  return new Request("https://platform.example/api/applications", { method: "POST", headers });
}

test("split transport pins one browser origin and one canonical IP",t=>{
  const previous={WEB_TRUSTED_ORIGIN:process.env.WEB_TRUSTED_ORIGIN,AUTH_URL:process.env.AUTH_URL};
  t.after(()=>{for(const [name,value] of Object.entries(previous)){if(value===undefined)delete process.env[name];else process.env[name]=value;}});
  process.env.WEB_TRUSTED_ORIGIN="https://business.example";process.env.AUTH_URL="https://foreign.example";
  const token=createCsrfToken();
  assert.throws(()=>assertSameOrigin(writeRequest("https://foreign.example",token,token)),/Invalid request origin/);
  assert.doesNotThrow(()=>assertSameOrigin(writeRequest("https://business.example",token,token)));
  assert.equal(resolveClientIpFromHeaders(new Headers({"x-forwarded-for":"192.0.2.8","cf-connecting-ip":"127.0.0.1"})),"192.0.2.8");
  for(const value of ["127.0.0.1, 192.0.2.8","garbage",""])assert.equal(resolveClientIpFromHeaders(new Headers({"x-forwarded-for":value,"cf-connecting-ip":"127.0.0.1"})),null);
});

test("same-origin writes require matching cookie and header tokens", () => {
  const token = createCsrfToken();
  assert.doesNotThrow(() => assertSameOrigin(writeRequest("https://platform.example", token, token)));
  for (const [cookie, header] of [[undefined, token], [token, undefined], [token, createCsrfToken()]]) {
    assert.throws(() => assertSameOrigin(writeRequest("https://platform.example", cookie, header)), /Invalid CSRF token/);
  }
  assert.equal(isValidCsrfPair("short", token), false);
});

test("valid tokens do not allow a foreign origin", () => {
  const token = createCsrfToken();
  assert.throws(() => assertSameOrigin(writeRequest("https://foreign.example", token, token)), /Invalid request origin/);
  assert.doesNotThrow(() => assertSameOrigin(new Request("https://platform.example/api/applications")));
});

test("storage keys preserve legacy private scopes and reject non-canonical paths", () => {
  assert.deepEqual(parseUploadStorageKey("uploads/registration/application-1/file.pdf"), {
    storageKey: "uploads/registration/application-1/file.pdf", scope: "registration",
    bucket: "application-1", fileName: "file.pdf", visibility: "private", isLegacy: true,
  });
  assert.equal(parseUploadStorageKey("uploads/public/club/math/cover.webp")?.visibility, "public");
  for (const key of ["/uploads/private/avatar/user/a.png", "uploads/private/avatar/../a.png",
    "uploads/private/avatar/user/%2e%2e", "uploads/private/avatar/user//a.png",
    "uploads/private/unknown/user/a.png", "uploads/private/avatar/user/nested/a.png"]) {
    assert.equal(parseUploadStorageKey(key), null, key);
  }
});

test("public attachment storage keys normalize legacy competition keys only", () => {
  assert.equal(
    normalizePublicAttachmentStorageKey("competition/c-1/guide.pdf", "c-1"),
    "uploads/competition/c-1/guide.pdf",
  );
  assert.equal(
    normalizePublicAttachmentStorageKey("uploads/public/competition/c-1/guide.pdf", "c-1"),
    "uploads/public/competition/c-1/guide.pdf",
  );
  assert.equal(
    normalizePublicAttachmentStorageKey("uploads/competition/c-1/guide.pdf", "c-1"),
    "uploads/competition/c-1/guide.pdf",
  );
  const previousPrefix = process.env.S3_OBJECT_PREFIX;
  process.env.S3_OBJECT_PREFIX = "media";
  try {
    assert.equal(
      normalizePublicAttachmentStorageKey("media/public/competition/c-1/guide.pdf", "c-1"),
      "media/public/competition/c-1/guide.pdf",
    );
    assert.equal(
      normalizePublicAttachmentStorageKey("media/competition/c-1/guide.pdf", "c-1"),
      "media/competition/c-1/guide.pdf",
    );
  } finally {
    if (previousPrefix === undefined) delete process.env.S3_OBJECT_PREFIX;
    else process.env.S3_OBJECT_PREFIX = previousPrefix;
  }
  for (const key of [
    "competition/c-2/guide.pdf",
    "uploads/public/competition/c-2/guide.pdf",
    "seed/math-modeling-2026/guide.pdf",
    "uploads/private/competition/c-1/guide.pdf",
    "uploads/registration/application-1/guide.pdf",
    "",
  ]) {
    assert.equal(normalizePublicAttachmentStorageKey(key, "c-1"), null, key);
  }
});

test("upload policies enforce scope and size instead of the global extension list alone", () => {
  assert.doesNotThrow(() => assertUploadAllowedForScope("club", "cover.WEBP", MAX_CLUB_FILE_SIZE_BYTES));
  assert.throws(() => assertUploadAllowedForScope("club", "cover.png", MAX_CLUB_FILE_SIZE_BYTES + 1), /exceeds limit/);
  assert.throws(() => assertUploadAllowedForScope("avatar", "report.pdf", 1), /not allowed for avatar/);
  assert.throws(() => assertUploadAllowedForScope("experience_cover", "cover.jpg", 1), /not allowed for experience_cover/);
  assert.throws(() => assertUploadAllowedForScope("club", "empty.png", 0), /Empty file/);
});

test("approval and cancellation retain terminal-state semantics", () => {
  assert.equal(toNextStatus("submitted", "approve"), "approved");
  assert.equal(toNextStatus("rejected", "resubmit"), "submitted");
  assert.throws(() => toNextStatus("approved", "resubmit"));
  for (const action of ["approve", "reject", "withdraw", "cancel", "resubmit"] as const) {
    assert.throws(() => toNextStatus("cancelled", action), action);
  }
});

test("reviewed and withdrawn records reject illegal review transitions", () => {
  assert.throws(() => toNextStatus("approved", "reject"));
  assert.throws(() => toNextStatus("withdrawn", "approve"));
  assert.throws(() => toNextStatus("withdrawn", "reject"));
});

test("registration window preserves deadline equality and the previous-recording mode", () => {
  const end = new Date('2026-10-02T12:00:00Z');
  const competition = { status: 'registration_open' as const, registrationStartAt: null, registrationEndAt: end };
  assert.doesNotThrow(() => assertCompetitionRegistrationWindow(competition, 'submit', end));
  assert.throws(() => assertCompetitionRegistrationWindow(competition, 'submit', new Date(end.getTime() + 1)), /报名已截止/);
  assert.doesNotThrow(() => assertCompetitionRegistrationWindow({ ...competition, status: 'previous_recording' }, 'resubmit', end));
});

test("registration windows distinguish start/end +/-1ms for submit, resubmit and withdraw", () => {
  const start = new Date("2026-10-05T00:00:00Z");
  const end = new Date("2026-10-06T00:00:00Z");
  const competition = { status: "registration_open" as const, registrationStartAt: start, registrationEndAt: end };
  for (const action of ["submit", "resubmit", "withdraw"] as const) {
    assert.throws(() => assertCompetitionRegistrationWindow(competition, action, new Date(start.getTime() - 1)), /尚未开始/);
    for (const now of [start, new Date(start.getTime() + 1), new Date(end.getTime() - 1), end]) assert.doesNotThrow(() => assertCompetitionRegistrationWindow(competition, action, now));
    assert.throws(() => assertCompetitionRegistrationWindow(competition, action, new Date(end.getTime() + 1)), /已截止/);
    assert.throws(() => assertCompetitionRegistrationWindow({ ...competition, status: "archived" }, action, start));
  }
});
