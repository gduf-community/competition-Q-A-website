import process from "node:process";

import { config as loadEnv } from "dotenv";
import pg from "pg";

const { Client } = pg;

loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

// 与 src/lib/data/clubs.ts 中的静态数据保持一致，用于初始化 club / club_contact 表。
// 仅迁移基础信息与联系方式；flagshipActivities / relatedCompetitions 属于历史静态内容，
// 不在本次社团内容模块范围内，如需展示历史活动，请管理员登录后台手动补录为
// content_type = "event_summary" 的内容。
const clubSeeds = [
  {
    slug: "quant-investment",
    name: "量化投资工作室",
    shortName: "量化投资",
    slogan: "以AI赋能量化，用实战锤炼能力",
    description:
      "融合AI+量化技术，主打竞赛历练、项目实操与科研创作，依托专业师资与专属场地，打造系统化学习成长平台，带你解锁金融科技、数据建模与算法应用新领域。",
    focusAreas: ["量化投资", "AI金融融合", "数学建模", "数据分析", "算法编程"],
    joinGuide: "关注每学期招新通知，欢迎对量化、AI、数学建模感兴趣的同学加入。",
    coverImage: "/images/clubs/quant-club.jpg",
    themeColor: "from-cyan-500/20 to-blue-500/10",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "徐鹏程" },
      { contactType: "student_lead", label: "学生负责人", value: "李同学" },
      { contactType: "email", label: "联系邮箱", value: "84025375@qq.com" },
    ],
  },
  {
    slug: "java-tribe",
    name: "爪哇部落",
    shortName: "爪哇部落",
    slogan: "汇聚IT同好，共探技术成长之路",
    description:
      "以博采众长、共同进步为理念，搭建校内优质IT交流学习平台，常态化开展各类技术分享活动。这里可交流学习、考研经验，也能对接行业大厂前辈汲取经验，同时配备学习资料与内推资源，营造浓厚的技术氛围。",
    focusAreas: ["产品设计", "视觉创意设计", "前端开发", "后端开发", "算法研发"],
    joinGuide: "欢迎所有对IT技术感兴趣的同学加入，关注每学期招新信息。",
    coverImage: "/images/clubs/java-tribe.jpg",
    themeColor: "from-orange-500/20 to-red-500/10",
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
    name: "人工智能工作室",
    shortName: "AI工作室",
    slogan: "深耕本地大模型，打造AI学习实践平台",
    description:
      "围绕大模型本地化部署、AI应用开发、知识库搭建与智能体实践，搭建面向技术学习、项目实训、竞赛支持和经验交流的实践平台。",
    focusAreas: ["智能体开发", "工作流自动化", "大模型应用", "本地化部署", "知识库搭建"],
    joinGuide: "对AI技术感兴趣的同学均可报名，关注学期招新通知。",
    coverImage: "/images/clubs/ai-studio.jpg",
    themeColor: "from-violet-500/20 to-purple-500/10",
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
    name: "机器人工作室",
    shortName: "机器人工作室",
    slogan: "以机甲竞技践行工程理想",
    description:
      "广金首支深耕RoboMaster赛事的机器人战队BRICKS所属工作室，依托硬核技术打造竞技团队，专注培养综合型工程技术人才。BRICKS战队征战RoboMaster机甲大师高校系列赛（RMU），汇聚全国百余所高校同台比拼。",
    focusAreas: ["机械设计", "嵌入式开发", "视觉算法", "宣传运营"],
    joinGuide: "欢迎机械、嵌入式、视觉算法、宣传运营各方向同学加入，详情关注招新公告。",
    coverImage: "/images/clubs/bricks-team.jpg",
    themeColor: "from-rose-500/20 to-red-500/10",
    contacts: [
      { contactType: "advisor", label: "指导老师", value: "徐鹏程" },
      { contactType: "student_lead", label: "学生负责人", value: "李同学" },
      { contactType: "email", label: "联系邮箱", value: "1619907038@qq.com" },
    ],
  },
  {
    slug: "acm-team",
    name: "ACM集训队",
    shortName: "ACM集训队",
    slogan: "算法为剑，代码为盾",
    description:
      "以算法为刃，用代码锤炼实战能力。主打ICPC/CCPC等高水平算法竞赛，依托系统化训练体系与学长指导，常态化开展算法训练与模拟赛，帮助同学们扎实掌握数据结构与算法知识，锤炼编程思维与问题解决能力，备战算法赛事，与全国高校同台竞技。",
    focusAreas: ["ICPC/CCPC", "算法竞赛", "数据结构", "团队协作", "程序设计"],
    joinGuide: "欢迎对ACM-ICPC/CCPC比赛等算法比赛感兴趣的同学加入，关注每学期招新信息。",
    coverImage: "/images/clubs/acm-team.jpg",
    themeColor: "from-emerald-500/20 to-green-500/10",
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
    for (const [index, club] of clubSeeds.entries()) {
      await client.query("BEGIN");
      try {
        const existing = await client.query(
          `SELECT id FROM club WHERE slug = $1`,
          [club.slug],
        );

        let clubId;
        if (existing.rows.length > 0) {
          clubId = existing.rows[0].id;
          console.log(`[seed-clubs] skip existing club: ${club.slug}`);
        } else {
          const inserted = await client.query(
            `INSERT INTO club
              (slug, name, short_name, slogan, description, cover_image,
               theme_color, focus_areas, join_guide, is_active, display_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$10)
             RETURNING id`,
            [
              club.slug,
              club.name,
              club.shortName,
              club.slogan,
              club.description,
              club.coverImage,
              club.themeColor,
              JSON.stringify(club.focusAreas),
              club.joinGuide,
              index,
            ],
          );
          clubId = inserted.rows[0].id;
          console.log(`[seed-clubs] created club: ${club.slug} (${clubId})`);
        }

        // 联系方式采用全量覆盖策略，保证脚本可重复执行。
        await client.query(`DELETE FROM club_contact WHERE club_id = $1`, [
          clubId,
        ]);
        for (const [order, contact] of club.contacts.entries()) {
          await client.query(
            `INSERT INTO club_contact
              (club_id, contact_type, label, value, display_order)
             VALUES ($1,$2,$3,$4,$5)`,
            [clubId, contact.contactType, contact.label, contact.value, order],
          );
        }

        await client.query("COMMIT");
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
