#!/usr/bin/env node
/**
 * 社团模块 HTTP 链路测试 - 清理 TEST_ 前缀测试数据
 *
 * 删除 TEST_ 测试用户、club_admin 绑定、club_content 内容。
 */

import pg from "pg";

const { Client } = pg;

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://root:guq52l16NRHm3sv079dtfYL4Iox8PpQV@8.134.193.150:31212/zeabur";

async function main() {
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  console.log("已连接测试数据库");

  try {
    // 删除 TEST_ 用户相关的 club_content（外键依赖）
    const delContent = await client.query(
      `DELETE FROM club_content
       WHERE author_id IN (
         SELECT id FROM "user" WHERE name LIKE 'TEST_%'
       )`,
    );
    console.log(`删除 club_content: ${delContent.rowCount} 条`);

    // 删除 TEST_ 用户相关的 club_admin
    const delAdmin = await client.query(
      `DELETE FROM club_admin
       WHERE user_id IN (
         SELECT id FROM "user" WHERE name LIKE 'TEST_%'
       )`,
    );
    console.log(`删除 club_admin: ${delAdmin.rowCount} 条`);

    // 删除 TEST_ 用户
    const delUser = await client.query(`DELETE FROM "user" WHERE name LIKE 'TEST_%'`);
    console.log(`删除 TEST_ 用户: ${delUser.rowCount} 条`);

    console.log("\n✅ 测试数据清理完成");
  } catch (error) {
    console.error("❌ 清理失败:", error.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("❌ 脚本异常:", error);
  process.exit(1);
});