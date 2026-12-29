import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  buildProtectedUserFields, buildProtectedSnapshotFields, hashEmailLookup,
  resolveDisplayStudentNo, resolveStoredEmail, resolveStoredPhone, resolveSnapshotEmail,
} from "../../src/lib/security/personal-data";

const envNames = ["AUTH_SECRET", "PERSONAL_DATA_ENCRYPTION_KEY", "PERSONAL_DATA_ENCRYPTION_KEYS", "PERSONAL_DATA_ENCRYPTION_KEY_ID", "NODE_ENV"] as const;
const environment: Record<string, string | undefined> = process.env;
const saved = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
afterEach(() => {
  for (const name of envNames) {
    if (saved[name] === undefined) delete process.env[name];
    else environment[name] = saved[name];
  }
});
function configure() {
  process.env.AUTH_SECRET = "synthetic-auth-secret-retained-for-legacy-data";
  delete process.env.PERSONAL_DATA_ENCRYPTION_KEY;
  delete process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID;
  process.env.PERSONAL_DATA_ENCRYPTION_KEYS = JSON.stringify({ old: "12".repeat(32), current: "34".repeat(32) });
}

test("display student numbers require a student source and never fall back from damaged ciphertext", t => {
  configure();
  const studentNo = "Ab123xy09";
  const legacy = { analyticsStudentKind: "student", studentNo, studentNoCiphertext: null };
  assert.equal(resolveDisplayStudentNo(legacy), studentNo);
  for (const value of [null, "", "shadow-123456789", "12345678", "123456789\n", "１２３４５６７８９"]) {
    assert.equal(resolveDisplayStudentNo({ ...legacy, studentNo: value }), null);
  }
  for (const analyticsStudentKind of ["teacher", "unknown", "test"]) {
    assert.equal(resolveDisplayStudentNo({ ...legacy, analyticsStudentKind, studentNo: "123456789" }), null);
  }
  for (const keyId of ["", "current"]) {
    process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID = keyId;
    const encrypted = buildProtectedUserFields({ studentNo });
    assert.equal(resolveDisplayStudentNo({ ...legacy, studentNo: encrypted.studentNo!, studentNoCiphertext: encrypted.studentNoCiphertext! }), studentNo);
    assert.equal(resolveDisplayStudentNo({ ...legacy, analyticsStudentKind: "teacher", studentNoCiphertext: encrypted.studentNoCiphertext! }), null);
  }
  const warn = t.mock.method(console, "warn", () => {});
  for (const studentNoCiphertext of ["", "damaged-ciphertext"]) {
    assert.equal(resolveDisplayStudentNo({ ...legacy, studentNoCiphertext }), null);
  }
  assert.equal(warn.mock.callCount(), 1);
  assert.doesNotMatch(JSON.stringify(warn.mock.calls[0].arguments), /Ab123xy09|damaged-ciphertext/);
});

test("key rotation keeps legacy, prior version, snapshots and lookup identities readable", () => {
  configure();
  const legacy = buildProtectedUserFields({ email: "Student@Example.invalid" });
  process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID = "old";
  const prior = buildProtectedUserFields({ email: "Student@Example.invalid" });
  const snapshot = buildProtectedSnapshotFields({ email: "Student@Example.invalid" });
  process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID = "current";
  const current = buildProtectedUserFields({ email: "Student@Example.invalid" });
  assert.ok(current.emailCiphertext?.startsWith("v1.current."));
  assert.notEqual(prior.emailCiphertext, current.emailCiphertext);
  for (const row of [legacy, prior, current]) {
    assert.equal(resolveStoredEmail(row), "student@example.invalid");
    assert.equal(row.emailHash, hashEmailLookup("Student@Example.invalid"));
    assert.equal(row.email, legacy.email);
  }
  assert.equal(resolveSnapshotEmail(snapshot), "student@example.invalid");
  // Reader-only rollout / rollback stops new versioned writes but still reads them.
  delete process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID;
  assert.equal(resolveStoredEmail(current), "student@example.invalid");
  assert.equal(buildProtectedUserFields({ email: "student@example.invalid" }).emailCiphertext?.split(".").length, 3);
});

test("lost, malformed, substituted and tampered ciphertext fail closed without plaintext fallback", () => {
  configure();
  process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID = "old";
  const row = buildProtectedUserFields({ email: "student@example.invalid" });
  const ciphertext = row.emailCiphertext!;
  assert.throws(() => resolveStoredPhone({ phone: "fallback", phoneCiphertext: ciphertext }), /Unable to decrypt personal data/);
  for (const damaged of [ciphertext + ".extra", ciphertext.replace("v1.old.", "v2.old."), ciphertext.replace("v1.old.", "v1.current."), "invalid", ciphertext.slice(0, -3)]) {
    assert.throws(() => resolveStoredEmail({ email: "fallback@example.invalid", emailCiphertext: damaged }), /Unable to decrypt personal data/);
  }
  process.env.PERSONAL_DATA_ENCRYPTION_KEYS = JSON.stringify({ current: "34".repeat(32) });
  assert.throws(() => resolveStoredEmail(row), /Unable to decrypt personal data/);
  assert.equal(resolveStoredEmail({ email: "legacy@example.invalid" }), "legacy@example.invalid");
});

test("invalid or shared configured keys and production default key are rejected", () => {
  configure();
  process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID = "current";
  for (const keys of ["not-json", "null", "[]", "{}", '{"current":"short"}']) {
    process.env.PERSONAL_DATA_ENCRYPTION_KEYS = keys;
    assert.throws(() => buildProtectedUserFields({ email: "student@example.invalid" }), /personal data key/i);
  }
  process.env.AUTH_SECRET = "34".repeat(32);
  process.env.PERSONAL_DATA_ENCRYPTION_KEYS = JSON.stringify({ current: process.env.AUTH_SECRET });
  assert.throws(() => buildProtectedUserFields({ email: "student@example.invalid" }), /independent/);
  delete process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID;
  delete process.env.AUTH_SECRET;
  environment.NODE_ENV = "production";
  assert.throws(() => buildProtectedUserFields({ email: "student@example.invalid" }), /configured key/);
});
