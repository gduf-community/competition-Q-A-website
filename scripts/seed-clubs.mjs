import process from "node:process";

import { config as loadEnv } from "dotenv";
import pg from "pg";

const { Client } = pg;

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

/**
 * 与 src/lib/data/clubs.ts 中的 slug 保持一致。
 * 社团基础信息来自静态配置，本脚本仅初始化 club_contact 表。
 */
const KNOWN_CLUB_SLUGS = new Set([
  "quant-investment",
  "java-tribe",
  "ai-studio",
  "bricks-team",
  "acm-team",
]);

const contactSeeds = [
  {
    slug: "quant-investment",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "徐鹏程" },
      { contactType: "student_lead", label: "学生负责人", value: "李同学" },
      { contactType: "email", label: "联系邮箱", value: "84025375@qq.com" },
    ],
  },
  {
    slug: "java-tribe",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "钟培权" },
      { contactType: "student_lead", label: "学生负责人", value: "郑博诚" },
      {
        contactType: "email",
        label: "联系邮箱",
        value: "java-tribe@college.example",
      },
    ],
  },
  {
    slug: "ai-studio",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "徐鹏程" },
      { contactType: "student_lead", label: "学生负责人", value: "林同学" },
      {
        contactType: "email",
        label: "联系邮箱",
        value: "ai-studio@college.example",
      },
    ],
  },
  {
    slug: "bricks-team",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "徐鹏程" },
      { contactType: "student_lead", label: "学生负责人", value: "李同学" },
      { contactType: "email", label: "联系邮箱", value: "1619907038@qq.com" },
    ],
  },
  {
    slug: "acm-team",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "万德焕" },
      { contactType: "student_lead", label: "学生负责人", value: "郭同学" },
      { contactType: "email", label: "联系邮箱", value: "acm@college.example" },
    ],
  },
];

function buildDatabaseUrl() {
  if (process.env.DATABASE_URL?.trim()) {
    const raw = process.env.DATABASE_URL.trim();
    try {
      new URL(raw);
      return raw;
    } catch {
      const schemeIndex = raw.indexOf("://");
      if (schemeIndex <= 0) {
        throw new Error("DATABASE_URL 格式不合法。");
      }
      const prefix = raw.slice(0, schemeIndex + 3);
      const rest = raw.slice(schemeIndex + 3);
      const slashIndex = rest.indexOf("/");
      if (slashIndex < 0) {
        throw new Error("DATABASE_URL 格式不合法。");
      }
      const authority = rest.slice(0, slashIndex);
      const dbPath = rest.slice(slashIndex + 1);
      const atIndex = authority.lastIndexOf("@");
      if (atIndex < 0) {
        throw new Error("DATABASE_URL 缺少账号信息。");
      }
      const rawAuth = authority.slice(0, atIndex);
      const host = authority.slice(atIndex + 1);
      const colonIndex = rawAuth.indexOf(":");
      if (colonIndex < 0) {
        throw new Error("DATABASE_URL 缺少密码信息。");
      }
      const rawUser = rawAuth.slice(0, colonIndex);
      const rawPassword = rawAuth.slice(colonIndex + 1);
      const user = encodeURIComponent(decodeURIComponent(rawUser));
      const password = encodeURIComponent(decodeURIComponent(rawPassword));
      return `${prefix}${user}:${password}@${host}/${dbPath}`;
    }
  }

  const host = process.env.PGHOST;
  const port = process.env.PGPORT;
  const database = process.env.PGDATABASE;
  const user = process.env.PGUSER;
  const password = process.env.PGPASSWORD ?? "";
  if (!host || !port || !database || !user) {
    throw new Error(
      "缺少数据库配置。请设置 DATABASE_URL 或 PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD。",
    );
  }
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
}

async function main() {
  const client = new Client({ connectionString: buildDatabaseUrl() });
  await client.connect();

  try {
    for (const club of contactSeeds) {
      if (!KNOWN_CLUB_SLUGS.has(club.slug)) {
        throw new Error(`未知社团 slug：${club.slug}`);
      }

      await client.query("BEGIN");
      try {
        await client.query(`DELETE FROM club_contact WHERE club_slug = $1`, [
          club.slug,
        ]);

        for (const [order, contact] of club.contacts.entries()) {
          await client.query(
            `INSERT INTO club_contact
              (club_slug, contact_type, label, value, display_order)
             VALUES ($1,$2,$3,$4,$5)`,
            [
              club.slug,
              contact.contactType,
              contact.label,
              contact.value,
              order,
            ],
          );
        }

        await client.query("COMMIT");
        console.log(
          `[seed-clubs] upserted ${club.contacts.length} contacts for ${club.slug}`,
        );
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    console.log("[seed-clubs] done.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("[seed-clubs] failed:", error);
  process.exitCode = 1;
});
