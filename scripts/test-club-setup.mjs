#!/usr/bin/env node
/**
 * 社团模块 HTTP 链路测试 - 测试数据准备脚本
 *
 * 创建 TEST_ 前缀测试用户并绑定社团管理员：
 *  - test.club.admin.quant@test.local → 量化投资工作室管理员（A）
 *  - test.club.admin.java@test.local   → 爪哇部落管理员（B）
 *  - test.club.user@test.local         → 普通用户（非管理员）
 *
 * 注意：本脚本会写入测试数据库，数据带 TEST_ 前缀，可用 test-club-cleanup.mjs 清理。
 * 
 * 使用方法：
 *   DATABASE_URL="postgresql://user:pass@host:port/db" TEST_PASSWORD="your-password" node scripts/test-club-setup.mjs
 */

import pg from "pg";
import { hash } from "bcryptjs";
import {
  createCipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

const { Client } = pg;

// ---------- 连到测试库 ----------
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error(
    "❌ 缺少 DATABASE_URL，请通过环境变量提供测试数据库连接\n" +
    '示例: DATABASE_URL="postgresql://user:pass@host:port/db" node scripts/test-club-setup.mjs'
  );
  process.exit(1);
}

// ---------- 测试密码 ----------
// 强制要求设置测试密码，避免默认密码泄露风险
const TEST_PASSWORD = process.env.TEST_PASSWORD;

if (!TEST_PASSWORD) {
  console.error(
    "❌ 请设置 TEST_PASSWORD 环境变量\n" +
    '示例: TEST_PASSWORD="your-test-password" node scripts/test-club-setup.mjs'
  );
  process.exit(1);
}

// 与 src/lib/security/personal-data.ts 一致的加密 key
const ENC_KEY = createHash("sha256")
  .update(
    process.env.PERSONAL_DATA_ENCRYPTION_KEY?.trim() ||
      process.env.AUTH_SECRET?.trim() ||
      "competition-personal-data-dev-key",
  )
  .digest();

function encryptEmail(value) {
  const normalized = value.trim().toLowerCase();
  const hashKey = createHash("sha256")
    .update(`email:${normalized}`)
    .digest("hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(normalized, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    email: `shadow-${hashKey.slice(0, 24)}@local.invalid`,
    emailHash: hashKey,
    emailCiphertext: `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`,
  };
}

// 测试账号定义
const TEST_USERS = [
  {
    name: "TEST_管理员A_量化",
    email: "test.club.admin.quant@test.local",
    password: TEST_PASSWORD,
    managedClubs: ["quant-investment"],
  },
  {
    name: "TEST_管理员B_爪哇",
    email: "test.club.admin.java@test.local",
    password: TEST_PASSWORD,
    managedClubs: ["java-tribe"],
  },
  {
    name: "TEST_普通用户",
    email: "test.club.user@test.local",
    password: TEST_PASSWORD,
    managedClubs: [],
  },
];

async function main() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  console.log("✅ 已连接测试数据库");

  try {
    for (const user of TEST_USERS) {
      const protectedEmail = encryptEmail(user.email);
      const passwordHash = await hash(user.password, 10);

      // 检查是否已存在（幂等）
      const existing = await client.query(
        `SELECT id FROM "user" WHERE email_hash = $1 LIMIT 1`,
        [protectedEmail.emailHash],
      );

      let userId = existing.rows[0]?.id;
      if (userId) {
        console.log(`⏭️  用户已存在，跳过创建: ${user.email}`);
      } else {
        const inserted = await client.query(
          `INSERT INTO "user"
            (name, email, status, password_hash, email_hash, email_ciphertext)
           VALUES ($1, $2, 'active'::user_status, $3, $4, $5)
           RETURNING id`,
          [
            user.name,
            protectedEmail.email,
            passwordHash,
            protectedEmail.emailHash,
            protectedEmail.emailCiphertext,
          ],
        );
        userId = inserted.rows[0]?.id;
        console.log(`✅ 已创建用户: ${user.email} (id=${userId})`);
      }

      // 绑定社团管理员（如果有）
      for (const clubSlug of user.managedClubs) {
        const existing = await client.query(
          `SELECT id FROM club_admin
           WHERE club_slug = $1 AND user_id = $2 AND revoked_at IS NULL
           LIMIT 1`,
          [clubSlug, userId],
        );

        if (existing.rows[0]) {
          console.log(`⏭️  已存在 ${clubSlug} 管理员绑定，跳过`);
        } else {
          await client.query(
            `INSERT INTO club_admin (club_slug, user_id, granted_by)
             VALUES ($1, $2, $2)`,
            [clubSlug, userId],
          );
          console.log(`✅ 已绑定 ${clubSlug} 管理员: ${user.name}`);
        }
      }
    }

    console.log("\n✅ 测试数据准备完成");
    console.log("📋 测试账号列表：");
    console.log("  - 管理员A: test.club.admin.quant@test.local → quant-investment");
    console.log("  - 管理员B: test.club.admin.java@test.local → java-tribe");
    console.log("  - 普通用户: test.club.user@test.local");
    console.log("\n💡 提示: 测试密码由 TEST_PASSWORD 环境变量指定");
  } catch (error) {
    console.error("❌ 准备失败:", error.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("❌ 脚本异常:", error);
  process.exit(1);
});