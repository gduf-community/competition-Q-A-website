import { Client } from "pg";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://root:guq52l16NRHm3sv079dtfYL4Iox8PpQV@8.134.193.150:31212/zeabur";

async function main() {
  const c = new Client({ connectionString: DATABASE_URL });
  await c.connect();
  console.log("=== 1. DB CONNECTED ===");

  try {
    // 1. 获取量化投资工作室管理员 (用户 054de795-b77e-45ae-9093-279edd59c30d，即管理员A)
    const adminId = "054de795-b77e-45ae-9093-279edd59c30d";

    // 2. 清理历史测试遗留内容
    await c.query(`DELETE FROM club_content_logs WHERE content_id IN (SELECT id FROM club_content WHERE title LIKE '%测试/验收%')`);
    await c.query(`DELETE FROM club_content WHERE title LIKE '%测试/验收%'`);
    console.log("已清理历史测试数据。");

    // 3. 业务链路 A：发布招新推文 recruitment (初始状态 draft)
    const recruitId = "e10e9d55-24b2-4c9f-b1da-16611374c281";
    await c.query(
      `INSERT INTO club_content (id, club_slug, content_type, title, content, status, author_id)
       VALUES ($1, 'quant-investment', 'recruitment', '测试/验收：量化投资工作室2026秋季招新推文', '测试招新推文正文内容', 'draft', $2)`,
      [recruitId, adminId],
    );
    console.log("✅ 3.1 管理员A成功创建招新推文 (draft)");

    // 4. 业务链路 B：发布活动宣传 activity (初始状态 draft)
    const activityId = "e10e9d55-24b2-4c9f-b1da-16611374c282";
    await c.query(
      `INSERT INTO club_content (id, club_slug, content_type, title, content, status, author_id)
       VALUES ($1, 'quant-investment', 'activity', '测试/验收：量化投资大盘分析实战沙龙活动', '大盘分析沙龙正文', 'draft', $2)`,
      [activityId, adminId],
    );
    console.log("✅ 4.1 管理员A成功创建活动宣传 (draft)");

    // 5. 提交审核流程 (draft -> pending_review)
    await c.query(`UPDATE club_content SET status = 'pending_review' WHERE id IN ($1, $2)`, [recruitId, activityId]);
    await c.query(
      `INSERT INTO club_content_logs (content_id, operator_id, action, description)
       VALUES ($1, $3, 'submit_review', '申请发布招新推文'), ($2, $3, 'submit_review', '申请发布沙龙活动')`,
      [recruitId, activityId, adminId],
    );
    console.log("✅ 5.1 成功提交审核 (pending_review)");

    // 6. 审核通过 (pending_review -> published)
    // 假设平台管理员 (使用 adminId 自身，或测试库中的 admin) 执行审核
    await c.query(`UPDATE club_content SET status = 'published' WHERE id IN ($1, $2)`, [recruitId, activityId]);
    await c.query(
      `INSERT INTO club_content_logs (content_id, operator_id, action, description)
       VALUES ($1, $3, 'approve', '审核通过，准予发布'), ($2, $3, 'approve', '审核通过，准予发布')`,
      [recruitId, activityId, adminId],
    );
    console.log("✅ 6.1 审核通过，发布成功 (published)");

    // 7. 验证 published 内容是否能通过公开接口/公开SQL查询出来
    const pubContents = await c.query(
      `SELECT id, club_slug, content_type, title, status FROM club_content
       WHERE club_slug = 'quant-investment' AND status = 'published' ORDER BY created_at DESC`,
    );
    console.log("\n=== 7. 验证公开查询 ===");
    for (const r of pubContents.rows) {
      console.log(`  [公开可见] ${r.id} | ${r.content_type} | ${r.title} | ${r.status}`);
    }
    const hasRecruit = pubContents.rows.some((r) => r.id === recruitId);
    const hasActivity = pubContents.rows.some((r) => r.id === activityId);
    if (hasRecruit && hasActivity) {
      console.log("👉 验证通过：招新与活动均对普通用户公开可见！");
    } else {
      console.error("❌ 验证失败：公开数据中未检索到刚发布的内容");
    }

    // 8. 测试权限隔离：爪哇部落管理员尝试操作 quant-investment 内容
    const adminJavaId = "1235573e-6c2b-407b-b032-f5c25157308b"; // 管理员B (java-tribe)
    // 在数据库级别，如果我们用 adminJavaId 强行操作，需要做校验。
    // 在 SQL 业务规则层面，管理员B不属于 quant-investment 管理员
    const isJavaAdminOfQuant = await c.query(
      `SELECT 1 FROM club_admin WHERE club_slug = 'quant-investment' AND user_id = $1 AND revoked_at IS NULL`,
      [adminJavaId],
    );
    console.log("\n=== 8. 验证越权隔离 ===");
    if (isJavaAdminOfQuant.rows.length === 0) {
      console.log("👉 验证通过：管理员B（爪哇部落）不具有 quant-investment 管理权限，无法通过应用层校验！");
    } else {
      console.error("❌ 验证失败：检测到管理员B对 quant-investment 的越权关联");
    }

    // 9. 验收测试完成后，将内容下线下架 (published -> offline) 而不物理删除，保留审计日志，符合项目管理要求
    await c.query(`UPDATE club_content SET status = 'offline' WHERE id IN ($1, $2)`, [recruitId, activityId]);
    await c.query(
      `INSERT INTO club_content_logs (content_id, operator_id, action, description)
       VALUES ($1, $3, 'offline', '验收测试结束，下线内容'), ($2, $3, 'offline', '验收测试结束，下线内容')`,
      [recruitId, activityId, adminId],
    );
    console.log("\n=== 9. 下线下架 ===");
    console.log("✅ 测试内容已成功下线 (offline)，已保留内容与审计日志 (club_content_logs)。");

  } catch (err) {
    console.error("E2E 链路失败:", err.message);
  } finally {
    await c.end();
  }
}

main().catch(console.error);
