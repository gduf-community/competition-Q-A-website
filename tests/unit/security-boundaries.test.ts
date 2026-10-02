import { assertCompetitionRegistrationWindow } from "@/lib/registration-policy";
import assert from "node:assert/strict";
import { test } from "node:test";

import { createCsrfToken, CSRF_COOKIE_NAME, CSRF_HEADER_NAME, isValidCsrfPair } from "@/lib/security/csrf";
import { assertSameOrigin } from "@/lib/security/origin-guard";
import { parseUploadStorageKey } from "@/lib/storage/storage-key";
import { assertUploadAllowedForScope, MAX_CLUB_FILE_SIZE_BYTES } from "@/lib/storage/upload-policy";
import { toNextStatus } from "@/server/services/application-status-service";

function writeRequest(origin: string, cookieToken?: string, headerToken?: string) {
  const headers = new Headers({ origin });
  if (cookieToken) headers.set("cookie", `${CSRF_COOKIE_NAME}=${cookieToken}`);
  if (headerToken) headers.set(CSRF_HEADER_NAME, headerToken);
  return new Request("https://platform.example/api/applications", { method: "POST", headers });
}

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
