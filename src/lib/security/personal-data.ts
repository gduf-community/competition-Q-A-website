import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

type SensitiveFieldKind = "email" | "studentNo" | "phone";
type SensitiveSnapshot = Record<string, unknown> | null | undefined;

interface ProtectedSensitiveField {
  legacyValue: string;
  hash: string;
  ciphertext: string;
}

function normalizeSensitiveValue(kind: SensitiveFieldKind, value: string) {
  const trimmed = value.trim();
  if (kind === "email") {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function resolveEncryptionKey() {
  const configured =
    process.env.PERSONAL_DATA_ENCRYPTION_KEY?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    "competition-personal-data-dev-key";
  return createHash("sha256").update(configured).digest();
}

function createSensitiveHash(kind: SensitiveFieldKind, value: string) {
  const normalized = normalizeSensitiveValue(kind, value);
  return createHash("sha256").update(`${kind}:${normalized}`).digest("hex");
}

function buildLegacyShadowValue(kind: SensitiveFieldKind, hash: string) {
  const fragment = hash.slice(0, 24);
  if (kind === "email") {
    return `shadow-${fragment}@local.invalid`;
  }
  return `shadow-${fragment}`;
}

function encryptSensitiveValue(kind: SensitiveFieldKind, value: string) {
  const normalized = normalizeSensitiveValue(kind, value);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resolveEncryptionKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptSensitiveValue(ciphertext: string | null | undefined) {
  if (!ciphertext) return null;

  const [ivText, tagText, payloadText] = ciphertext.split(".");
  if (!ivText || !tagText || !payloadText) {
    return null;
  }

  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      resolveEncryptionKey(),
      Buffer.from(ivText, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tagText, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(payloadText, "base64url")),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

function readSnapshotString(snapshot: SensitiveSnapshot, key: string) {
  const value = snapshot?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function protectSensitiveField(kind: SensitiveFieldKind, value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const normalized = normalizeSensitiveValue(kind, value);
  if (!normalized) {
    return null;
  }

  const hash = createSensitiveHash(kind, normalized);
  return {
    legacyValue: buildLegacyShadowValue(kind, hash),
    hash,
    ciphertext: encryptSensitiveValue(kind, normalized),
  } satisfies ProtectedSensitiveField;
}

export function buildProtectedUserFields(input: {
  email?: string | null;
  studentNo?: string | null;
  phone?: string | null;
}) {
  const email = protectSensitiveField("email", input.email);
  const studentNo = protectSensitiveField("studentNo", input.studentNo);
  const phone = protectSensitiveField("phone", input.phone);

  return {
    ...(email
      ? {
          email: email.legacyValue,
          emailHash: email.hash,
          emailMasked: maskEmail(normalizeSensitiveValue("email", input.email!)),
          emailCiphertext: email.ciphertext,
        }
      : {}),
    ...(studentNo
      ? {
          studentNo: studentNo.legacyValue,
          studentNoHash: studentNo.hash,
          studentNoCiphertext: studentNo.ciphertext,
        }
      : {}),
    ...(phone
      ? {
          phone: phone.legacyValue,
          phoneHash: phone.hash,
          phoneCiphertext: phone.ciphertext,
        }
      : {}),
  };
}

export function buildProtectedTeamMemberFields(input: {
  email?: string | null;
  studentNo?: string | null;
  phone?: string | null;
}) {
  const fields = buildProtectedUserFields(input);
  delete fields.emailMasked;
  return fields;
}

export function buildProtectedSnapshotFields(input: {
  email?: string | null;
  studentNo?: string | null;
  phone?: string | null;
}) {
  const protectedFields = buildProtectedUserFields(input);
  const snapshot: Record<string, string | null> = {};

  if (input.email) {
    snapshot.emailMasked = maskEmail(normalizeSensitiveValue("email", input.email));
    snapshot.emailCiphertext = protectedFields.emailCiphertext ?? null;
  }
  if (input.studentNo) {
    snapshot.studentNoMasked = maskStudentNo(
      normalizeSensitiveValue("studentNo", input.studentNo),
    );
    snapshot.studentNoCiphertext = protectedFields.studentNoCiphertext ?? null;
  }
  if (input.phone) {
    snapshot.phoneMasked = maskPhone(normalizeSensitiveValue("phone", input.phone));
    snapshot.phoneCiphertext = protectedFields.phoneCiphertext ?? null;
  }

  return snapshot;
}

export function hashEmailLookup(value: string) {
  return createSensitiveHash("email", value);
}

export function hashStudentNoLookup(value: string) {
  return createSensitiveHash("studentNo", value);
}

export function hashPhoneLookup(value: string) {
  return createSensitiveHash("phone", value);
}

export function resolveStoredEmail(row: {
  email?: string | null;
  emailCiphertext?: string | null;
}) {
  return decryptSensitiveValue(row.emailCiphertext) ?? row.email ?? "";
}

export function resolveStoredStudentNo(row: {
  studentNo?: string | null;
  studentNoCiphertext?: string | null;
}) {
  return decryptSensitiveValue(row.studentNoCiphertext) ?? row.studentNo ?? null;
}

export function resolveStoredPhone(row: {
  phone?: string | null;
  phoneCiphertext?: string | null;
}) {
  return decryptSensitiveValue(row.phoneCiphertext) ?? row.phone ?? null;
}

export function resolveSnapshotEmail(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue(readSnapshotString(snapshot, "emailCiphertext"));
}

export function resolveSnapshotStudentNo(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue(readSnapshotString(snapshot, "studentNoCiphertext"));
}

export function resolveSnapshotPhone(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue(readSnapshotString(snapshot, "phoneCiphertext"));
}

export function resolveSnapshotMaskedEmail(snapshot: SensitiveSnapshot) {
  const masked = readSnapshotString(snapshot, "emailMasked");
  if (masked !== null) return masked;
  const email = resolveSnapshotEmail(snapshot);
  return email ? maskEmail(email) : null;
}

export function resolveSnapshotMaskedStudentNo(snapshot: SensitiveSnapshot) {
  const masked = readSnapshotString(snapshot, "studentNoMasked");
  if (masked !== null) return masked;
  const studentNo = resolveSnapshotStudentNo(snapshot);
  return studentNo ? maskStudentNo(studentNo) : null;
}

export function resolveSnapshotMaskedPhone(snapshot: SensitiveSnapshot) {
  const masked = readSnapshotString(snapshot, "phoneMasked");
  if (masked !== null) return masked;
  const phone = resolveSnapshotPhone(snapshot);
  return phone ? maskPhone(phone) : null;
}

export function maskEmail(value: string) {
  const [name, domain] = value.split("@");
  if (!name || !domain) return value;
  if (name.length <= 2) {
    return `${name[0] ?? "*"}*@${domain}`;
  }
  return `${name.slice(0, 2)}***@${domain}`;
}

export function maskPhone(value: string) {
  if (value.length <= 4) return "****";
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

export function maskStudentNo(value: string) {
  if (value.length <= 4) return "****";
  return `${value.slice(0, 2)}****${value.slice(-2)}`;
}
