import { eq } from "drizzle-orm";
import { config as loadEnv } from "dotenv";

import { getDb } from "@/lib/db/client";
import { isDatabaseConfigured } from "@/lib/db/config";
import { registrationTeamMembers, users } from "@/lib/db/schema";
import {
  buildProtectedUserFields,
  maskEmail,
  resolveStoredEmail,
  resolveStoredPhone,
  resolveStoredStudentNo,
} from "@/lib/security/personal-data";

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

interface BackfillCounters {
  scanned: number;
  updated: number;
  skippedShadowOnly: number;
}

function isLegacyShadowValue(value: string | null | undefined) {
  return typeof value === "string" && value.startsWith("shadow-");
}

function resolveRecoverableEmail(row: {
  email?: string | null;
  emailCiphertext?: string | null;
}) {
  if (row.emailCiphertext) {
    return resolveStoredEmail(row);
  }
  if (!row.email || isLegacyShadowValue(row.email)) {
    return null;
  }
  return row.email.trim().toLowerCase();
}

function resolveRecoverableStudentNo(row: {
  studentNo?: string | null;
  studentNoCiphertext?: string | null;
}) {
  if (row.studentNoCiphertext) {
    return resolveStoredStudentNo(row);
  }
  if (!row.studentNo || isLegacyShadowValue(row.studentNo)) {
    return null;
  }
  return row.studentNo.trim();
}

function resolveRecoverablePhone(row: {
  phone?: string | null;
  phoneCiphertext?: string | null;
}) {
  if (row.phoneCiphertext) {
    return resolveStoredPhone(row);
  }
  if (!row.phone || isLegacyShadowValue(row.phone)) {
    return null;
  }
  return row.phone.trim();
}

function hasShadowWithoutCiphertext(row: {
  email?: string | null;
  emailCiphertext?: string | null;
  studentNo?: string | null;
  studentNoCiphertext?: string | null;
  phone?: string | null;
  phoneCiphertext?: string | null;
}) {
  return (
    (isLegacyShadowValue(row.email) && !row.emailCiphertext) ||
    (isLegacyShadowValue(row.studentNo) && !row.studentNoCiphertext) ||
    (isLegacyShadowValue(row.phone) && !row.phoneCiphertext)
  );
}

function buildUserFieldUpdates(row: {
  email?: string | null;
  emailHash?: string | null;
  emailCiphertext?: string | null;
  studentNo?: string | null;
  studentNoHash?: string | null;
  studentNoCiphertext?: string | null;
  phone?: string | null;
  phoneHash?: string | null;
  phoneCiphertext?: string | null;
}) {
  const plainEmail = resolveRecoverableEmail(row);
  const plainStudentNo = resolveRecoverableStudentNo(row);
  const plainPhone = resolveRecoverablePhone(row);
  const protectedFields = buildProtectedUserFields({
    email: plainEmail,
    studentNo: plainStudentNo,
    phone: plainPhone,
  });
  const updates: Record<string, string> = {};

  if (
    plainEmail &&
    (!row.emailHash || !row.emailCiphertext || !isLegacyShadowValue(row.email))
  ) {
    updates.email = protectedFields.email!;
    updates.emailHash = protectedFields.emailHash!;
    updates.emailCiphertext = protectedFields.emailCiphertext!;
  }

  if (
    plainStudentNo &&
    (!row.studentNoHash ||
      !row.studentNoCiphertext ||
      !isLegacyShadowValue(row.studentNo))
  ) {
    updates.studentNo = protectedFields.studentNo!;
    updates.studentNoHash = protectedFields.studentNoHash!;
    updates.studentNoCiphertext = protectedFields.studentNoCiphertext!;
  }

  if (
    plainPhone &&
    (!row.phoneHash || !row.phoneCiphertext || !isLegacyShadowValue(row.phone))
  ) {
    updates.phone = protectedFields.phone!;
    updates.phoneHash = protectedFields.phoneHash!;
    updates.phoneCiphertext = protectedFields.phoneCiphertext!;
  }

  return updates;
}

async function backfillUsers() {
  const db = getDb();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      emailHash: users.emailHash,
      emailMasked: users.emailMasked,
      emailCiphertext: users.emailCiphertext,
      studentNo: users.studentNo,
      studentNoHash: users.studentNoHash,
      studentNoCiphertext: users.studentNoCiphertext,
      phone: users.phone,
      phoneHash: users.phoneHash,
      phoneCiphertext: users.phoneCiphertext,
    })
    .from(users);

  const counters: BackfillCounters = {
    scanned: rows.length,
    updated: 0,
    skippedShadowOnly: 0,
  };

  for (const row of rows) {
    const protectedFields = buildUserFieldUpdates(row);
    const email = resolveRecoverableEmail(row);
    if (email && row.emailMasked !== maskEmail(email)) protectedFields.emailMasked = maskEmail(email);

    if (Object.keys(protectedFields).length === 0) {
      if (hasShadowWithoutCiphertext(row)) {
        counters.skippedShadowOnly += 1;
      }
      continue;
    }

    await db.update(users).set(protectedFields).where(eq(users.id, row.id));
    counters.updated += 1;
  }

  return counters;
}

async function backfillRegistrationTeamMembers() {
  const db = getDb();
  const rows = await db
    .select({
      id: registrationTeamMembers.id,
      email: registrationTeamMembers.email,
      emailHash: registrationTeamMembers.emailHash,
      emailCiphertext: registrationTeamMembers.emailCiphertext,
      studentNo: registrationTeamMembers.studentNo,
      studentNoHash: registrationTeamMembers.studentNoHash,
      studentNoCiphertext: registrationTeamMembers.studentNoCiphertext,
      phone: registrationTeamMembers.phone,
      phoneHash: registrationTeamMembers.phoneHash,
      phoneCiphertext: registrationTeamMembers.phoneCiphertext,
    })
    .from(registrationTeamMembers);

  const counters: BackfillCounters = {
    scanned: rows.length,
    updated: 0,
    skippedShadowOnly: 0,
  };

  for (const row of rows) {
    const protectedFields = buildUserFieldUpdates(row);

    if (Object.keys(protectedFields).length === 0) {
      if (hasShadowWithoutCiphertext(row)) {
        counters.skippedShadowOnly += 1;
      }
      continue;
    }

    await db
      .update(registrationTeamMembers)
      .set(protectedFields)
      .where(eq(registrationTeamMembers.id, row.id));
    counters.updated += 1;
  }

  return counters;
}

async function main() {
  if (!isDatabaseConfigured()) {
    throw new Error("数据库未配置，无法执行个人敏感信息回填。");
  }

  const [userCounters, memberCounters] = await Promise.all([
    backfillUsers(),
    backfillRegistrationTeamMembers(),
  ]);

  console.log("[personal-data] user", userCounters);
  console.log("[personal-data] registration_team_member", memberCounters);

  if (
    userCounters.skippedShadowOnly > 0 ||
    memberCounters.skippedShadowOnly > 0
  ) {
    console.warn(
      "[personal-data] 存在仅剩 shadow 值且缺少 ciphertext 的历史记录，需要从备份或业务源补录后再执行回填。",
    );
  }
}

void main().catch((error) => {
  console.error("[personal-data] failed:", error);
  process.exitCode = 1;
});
