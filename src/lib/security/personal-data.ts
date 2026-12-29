import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

type SensitiveFieldKind = "email" | "studentNo" | "phone" | "teamDraft" | "message" | "messageReport";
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

function resolveEncryptionKey(keyId?: string) {
  if (keyId) {
    let keys: unknown;
    try {
      keys = JSON.parse(process.env.PERSONAL_DATA_ENCRYPTION_KEYS ?? "{}");
    } catch {
      throw new Error("Invalid personal data key configuration.");
    }
    if (!keys || typeof keys !== "object" || Array.isArray(keys)) {
      throw new Error("Invalid personal data key configuration.");
    }
    const entries = Object.entries(keys);
    if (entries.length === 0 || entries.length > 10) {
      throw new Error("Invalid personal data key configuration.");
    }
    for (const [id, value] of entries) {
      if (!/^[A-Za-z0-9_-]{1,32}$/.test(id) || typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
        throw new Error("Invalid personal data key configuration.");
      }
      if (value === process.env.AUTH_SECRET?.trim() || value === process.env.PERSONAL_DATA_ENCRYPTION_KEY?.trim()) {
        throw new Error("Personal data keys must be independent of legacy and authentication keys.");
      }
      for (const source of [process.env.AUTH_SECRET?.trim(), process.env.PERSONAL_DATA_ENCRYPTION_KEY?.trim()]) {
        if (source && Buffer.from(value, "hex").equals(createHash("sha256").update(source).digest())) {
          throw new Error("Personal data keys must be independent of legacy and authentication keys.");
        }
      }
    }
    const selected = entries.find(([id]) => id === keyId)?.[1];
    if (typeof selected !== "string") throw new Error("Personal data key is unavailable.");
    return Buffer.from(selected, "hex");
  }
  const configured =
    process.env.PERSONAL_DATA_ENCRYPTION_KEY?.trim() ||
    process.env.AUTH_SECRET?.trim();
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error("Personal data encryption requires a configured key.");
  }
  return createHash("sha256").update(configured || "competition-personal-data-dev-key").digest();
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
  const keyId = process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID?.trim();
  if (keyId && !/^[A-Za-z0-9_-]{1,32}$/.test(keyId)) {
    throw new Error("Invalid personal data key configuration.");
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resolveEncryptionKey(keyId), iv);
  if (keyId) cipher.setAAD(Buffer.from(`personal-data:v1:${keyId}:${kind}`));
  const encrypted = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  const payload = `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
  return keyId ? `v1.${keyId}.${payload}` : payload;
}

function decryptSensitiveValue(kind: SensitiveFieldKind, ciphertext: string | null | undefined) {
  if (!ciphertext) return null;

  try {
    const parts = ciphertext.split(".");
    const versioned = parts.length === 5 && parts[0] === "v1";
    if ((!versioned && parts.length !== 3) || (versioned && !/^[A-Za-z0-9_-]{1,32}$/.test(parts[1]))) {
      throw new Error("Invalid ciphertext.");
    }
    const keyId = versioned ? parts[1] : undefined;
    const [ivText, tagText, payloadText] = versioned ? parts.slice(2) : parts;
    const [iv, tag, payload] = [ivText, tagText, payloadText].map(value => {
      if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid ciphertext.");
      const decoded = Buffer.from(value, "base64url");
      if (decoded.toString("base64url") !== value) throw new Error("Invalid ciphertext.");
      return decoded;
    });
    if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid ciphertext.");
    const decipher = createDecipheriv(
      "aes-256-gcm",
      resolveEncryptionKey(keyId),
      iv,
    );
    if (keyId) decipher.setAAD(Buffer.from(`personal-data:v1:${keyId}:${kind}`));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(payload),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new Error("Unable to decrypt personal data.");
  }
}

export function protectMessage(value: string, kind: "message" | "messageReport" = "message") {
  // New private messages must never fall back to the authentication secret.
  if (process.env.NODE_ENV === "production" && !process.env.PERSONAL_DATA_ENCRYPTION_KEY_ID?.trim()) {
    throw new Error("A versioned personal data key is required for messaging.");
  }
  return encryptSensitiveValue(kind, value);
}

export function readProtectedMessage(ciphertext: string, kind: "message" | "messageReport" = "message") {
  const text = decryptSensitiveValue(kind, ciphertext);
  if (text === null) throw new Error("Missing message ciphertext.");
  return text;
}

export function encryptTeamDraft(draft: unknown) {
  return encryptSensitiveValue("teamDraft", JSON.stringify(draft));
}

export function decryptTeamDraft(ciphertext: string): unknown {
  return JSON.parse(decryptSensitiveValue("teamDraft", ciphertext)!);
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
  return decryptSensitiveValue("email", row.emailCiphertext) ?? row.email ?? "";
}

export function resolveStoredStudentNo(row: {
  studentNo?: string | null;
  studentNoCiphertext?: string | null;
}) {
  return decryptSensitiveValue("studentNo", row.studentNoCiphertext) ?? row.studentNo ?? null;
}

/** Only the account source distinguishes students from teachers with a legacy placeholder. */
export function resolveDisplayStudentNo(row: {
  analyticsStudentKind: string;
  studentNo: string | null;
  studentNoCiphertext: string | null;
}) {
  if (row.analyticsStudentKind !== "student") return null;
  try {
    const value = row.studentNoCiphertext === null
      ? row.studentNo
      : decryptSensitiveValue("studentNo", row.studentNoCiphertext);
    return value && /^[A-Za-z0-9]{9}$/.test(value) ? value : null;
  } catch {
    console.warn("[personal-data] Student number unavailable for display.");
    return null;
  }
}

export function resolveStoredPhone(row: {
  phone?: string | null;
  phoneCiphertext?: string | null;
}) {
  return decryptSensitiveValue("phone", row.phoneCiphertext) ?? row.phone ?? null;
}

export function resolveSnapshotEmail(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue("email", readSnapshotString(snapshot, "emailCiphertext"));
}

export function resolveSnapshotStudentNo(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue("studentNo", readSnapshotString(snapshot, "studentNoCiphertext"));
}

export function resolveSnapshotPhone(snapshot: SensitiveSnapshot) {
  return decryptSensitiveValue("phone", readSnapshotString(snapshot, "phoneCiphertext"));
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
