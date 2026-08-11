#!/usr/bin/env node
/**
 * 社团权限逻辑回归测试（无数据库依赖）
 *
 * 覆盖范围：src/server/permissions/club-permissions.ts 中所有权限判断函数
 * 通过注入 mock 的 loadManagedClubSlugs 返回数据，绕过 repository 数据库依赖。
 *
 * 运行方式：node scripts/test-club-permissions-logic.mjs
 * 注意：本脚本通过 tsx 转译运行，因为 import 的是 .ts 文件
 */

import process from "node:process";

// ---------------------------------------------------------------------------
// 测试统计
// ---------------------------------------------------------------------------
const results = [];
let passed = 0;
let failed = 0;

function record(name, outcome, detail = "") {
  results.push({ name, outcome, detail });
  if (outcome === "PASS") passed += 1;
  else failed += 1;
}

// ---------------------------------------------------------------------------
// 动态导入权限模块（经 tsx 转译）
// ---------------------------------------------------------------------------
async function loadClubPermissions() {
  const mod = await import("../src/server/permissions/club-permissions.ts");
  return mod;
}

async function loadClubErrors() {
  const mod = await import("../src/server/errors/club-errors.ts");
  return {
    ClubForbiddenError: mod.ClubForbiddenError,
    ClubStatusConflictError: mod.ClubStatusConflictError,
  };
}

// ---------------------------------------------------------------------------
// 辅助函数
// ---------------------------------------------------------------------------

/** 快速构造一个 ClubPermissionActor */
function makeActor(overrides = {}) {
  return {
    userId: "test-user-1",
    role: "student_user",
    roles: ["student_user"],
    managedClubSlugs: [],
    ...overrides,
  };
}

/** 构造一个 session user */
function makeSessionUser(overrides = {}) {
  return {
    id: "test-user-1",
    role: "student_user",
    roles: ["student_user"],
    ...overrides,
  };
}

/** 断言某个函数抛出指定错误类型 */
async function expectThrow(fn, ErrorClass, label) {
  try {
    await fn();
    record(label, "FAIL", `期望抛出 ${ErrorClass.name}，但未抛出`);
    return false;
  } catch (err) {
    if (err instanceof ErrorClass) {
      record(label, "PASS", `正确抛出 ${ErrorClass.name}`);
      return true;
    }
    record(label, "FAIL", `期望 ${ErrorClass.name}，实际 ${err?.constructor?.name}`);
    return false;
  }
}

/** 断言某个函数不抛错 */
async function expectNoThrow(fn, label) {
  try {
    await fn();
    record(label, "PASS");
    return true;
  } catch (err) {
    record(label, "FAIL", `不应抛出，实际 ${err?.constructor?.name}: ${err?.message}`);
    return false;
  }
}

// ---------------------------------------------------------------------------
// 主测试逻辑
// ---------------------------------------------------------------------------
async function main() {
  let clubPermissions;
  let clubErrors;
  try {
    clubPermissions = await loadClubPermissions();
    clubErrors = await loadClubErrors();
  } catch (err) {
    console.error("加载权限模块失败:", err);
    process.exit(1);
  }

  const {
    buildClubPermissionActor,
    isPlatformAdminRole,
    isClubContentReviewerRole,
    isClubManager,
    assertCanManageClubContent,
    assertCanReviewClubContent,
    assertCanManageClubAdmins,
    assertCanEditContent,
    assertCanArchiveClubContent,
  } = clubPermissions;
  const { ClubForbiddenError, ClubStatusConflictError } = clubErrors;

  console.log("=== 社团权限逻辑回归测试 ===\n");

  // ------------------------------------------------------------------
  // 1. buildClubPermissionActor
  // ------------------------------------------------------------------
  console.log("--- 1. buildClubPermissionActor ---");

  // 1.1 未登录用户（无 id）
  await expectThrow(
    () =>
      buildClubPermissionActor(
        makeSessionUser({ id: undefined }),
        async () => [],
      ),
    ClubForbiddenError,
    "1.1 无 id 用户构建 actor → 403",
  );

  // 1.2 普通学生用户：查询 managedClubSlugs
  const studentActor = await buildClubPermissionActor(
    makeSessionUser({ id: "student-1" }),
    async (userId) => {
      // mock：该用户不是任何社团管理员
      return [];
    },
  );
  record(
    "1.2 普通学生 actor 构建",
    studentActor.managedClubSlugs.length === 0 ? "PASS" : "FAIL",
    studentActor.managedClubSlugs.length === 0
      ? "managedClubSlugs 为空"
      : `managedClubSlugs=${JSON.stringify(studentActor.managedClubSlugs)}`,
  );

  // 1.3 社团管理员：返回其管理的社团
  const clubAdminActor = await buildClubPermissionActor(
    makeSessionUser({ id: "admin-quant" }),
    async (userId) => ["quant-investment"],
  );
  record(
    "1.3 社团管理员 actor 构建",
    clubAdminActor.managedClubSlugs.includes("quant-investment") ? "PASS" : "FAIL",
    clubAdminActor.managedClubSlugs.join(","),
  );

  // 1.4 平台管理员：跳过 club_admin 查询，直接返回空列表（但 isClubManager 仍放行）
  const superAdminActor = await buildClubPermissionActor(
    makeSessionUser({ id: "super-1", role: "super_admin", roles: ["super_admin"] }),
    async () => {
      throw new Error("不应调用 loadManagedClubSlugs");
    },
  );
  record(
    "1.4 平台管理员 actor 构建（跳过查询）",
    superAdminActor.managedClubSlugs.length === 0 ? "PASS" : "FAIL",
    "平台管理员不查询 club_admin",
  );

  // ------------------------------------------------------------------
  // 2. isPlatformAdminRole
  // ------------------------------------------------------------------
  console.log("--- 2. isPlatformAdminRole ---");

  record(
    "2.1 super_admin 是平台管理员",
    isPlatformAdminRole(makeActor({ role: "super_admin", roles: ["super_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "2.2 temporary_admin 是平台管理员",
    isPlatformAdminRole(makeActor({ role: "temporary_admin", roles: ["temporary_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "2.3 business_admin 不是平台管理员（仅可审核）",
    !isPlatformAdminRole(makeActor({ role: "business_admin", roles: ["business_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "2.4 student_user 不是平台管理员",
    !isPlatformAdminRole(makeActor({ role: "student_user", roles: ["student_user"] })) ? "PASS" : "FAIL",
  );
  record(
    "2.5 competition_admin 不是平台管理员",
    !isPlatformAdminRole(makeActor({ role: "competition_admin", roles: ["competition_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "2.6 主角色 student_user + 次要角色 super_admin 是平台管理员",
    isPlatformAdminRole(makeActor({ role: "student_user", roles: ["student_user", "super_admin"] })) ? "PASS" : "FAIL",
  );

  // ------------------------------------------------------------------
  // 3. isClubManager
  // ------------------------------------------------------------------
  console.log("--- 3. isClubManager ---");

  // 3.1 管理员管理自己的社团
  record(
    "3.1 管理员管理自己的社团 → true",
    isClubManager(makeActor({ managedClubSlugs: ["quant-investment"] }), "quant-investment") ? "PASS" : "FAIL",
  );
  // 3.2 管理员管理其他社团 → false
  record(
    "3.2 管理员不能管理其他社团 → false",
    !isClubManager(makeActor({ managedClubSlugs: ["quant-investment"] }), "java-tribe") ? "PASS" : "FAIL",
  );
  // 3.3 普通用户 → false
  record(
    "3.3 普通用户不是社团管理员 → false",
    !isClubManager(makeActor({}), "quant-investment") ? "PASS" : "FAIL",
  );
  // 3.4 平台管理员任意社团 → true
  record(
    "3.4 平台管理员任意社团 → true",
    isClubManager(makeActor({ role: "super_admin", roles: ["super_admin"] }), "bricks-team") ? "PASS" : "FAIL",
  );

  // ------------------------------------------------------------------
  // 4. assertCanManageClubContent
  // ------------------------------------------------------------------
  console.log("--- 4. assertCanManageClubContent ---");

  // 4.1 管理员管理自己的社团 → 放行
  await expectNoThrow(
    () => assertCanManageClubContent(makeActor({ managedClubSlugs: ["quant-investment"] }), "quant-investment"),
    "4.1 管理员管理自己的社团 → 放行",
  );
  // 4.2 管理员管理其他社团 → 403
  await expectThrow(
    () => assertCanManageClubContent(makeActor({ managedClubSlugs: ["quant-investment"] }), "java-tribe"),
    ClubForbiddenError,
    "4.2 管理员管理其他社团 → 403",
  );
  // 4.3 普通用户 → 403
  await expectThrow(
    () => assertCanManageClubContent(makeActor({}), "quant-investment"),
    ClubForbiddenError,
    "4.3 普通用户 → 403",
  );
  // 4.4 平台管理员 → 放行
  await expectNoThrow(
    () => assertCanManageClubContent(makeActor({ role: "super_admin", roles: ["super_admin"] }), "quant-investment"),
    "4.4 平台管理员 → 放行",
  );

  // ------------------------------------------------------------------
  // 5. assertCanReviewClubContent
  // ------------------------------------------------------------------
  console.log("--- 5. assertCanReviewClubContent ---");

  // 5.1 平台管理员可审核
  await expectNoThrow(
    () => assertCanReviewClubContent(makeActor({ role: "super_admin", roles: ["super_admin"] })),
    "5.1 super_admin 可审核 → 放行",
  );
  await expectNoThrow(
    () => assertCanReviewClubContent(makeActor({ role: "business_admin", roles: ["business_admin"] })),
    "5.2 business_admin 可审核 → 放行",
  );
  // 5.2 社团管理员（非平台管理员）不可审核
  await expectThrow(
    () => assertCanReviewClubContent(makeActor({ managedClubSlugs: ["quant-investment"] })),
    ClubForbiddenError,
    "5.3 社团管理员不可审核 → 403",
  );
  // 5.3 普通用户不可审核
  await expectThrow(
    () => assertCanReviewClubContent(makeActor({})),
    ClubForbiddenError,
    "5.4 普通用户不可审核 → 403",
  );

  // ------------------------------------------------------------------
  // 6. assertCanManageClubAdmins
  // ------------------------------------------------------------------
  console.log("--- 6. assertCanManageClubAdmins ---");

  // 6.1 super_admin 可管理管理员绑定
  await expectNoThrow(
    () => assertCanManageClubAdmins(makeActor({ role: "super_admin", roles: ["super_admin"] })),
    "6.1 super_admin 可管理管理员 → 放行",
  );
  // 6.2 temporary_admin 可管理管理员绑定
  await expectNoThrow(
    () => assertCanManageClubAdmins(makeActor({ role: "temporary_admin", roles: ["temporary_admin"] })),
    "6.2 temporary_admin 可管理管理员 → 放行",
  );
  // 6.3 business_admin 不可管理管理员绑定（只能审核）
  await expectThrow(
    () => assertCanManageClubAdmins(makeActor({ role: "business_admin", roles: ["business_admin"] })),
    ClubForbiddenError,
    "6.3 business_admin 不可管理管理员 → 403",
  );
  // 6.4 普通用户不可管理管理员绑定
  await expectThrow(
    () => assertCanManageClubAdmins(makeActor({})),
    ClubForbiddenError,
    "6.4 普通用户不可管理管理员 → 403",
  );
  // 6.5 社团管理员不可管理管理员绑定
  await expectThrow(
    () => assertCanManageClubAdmins(makeActor({ managedClubSlugs: ["quant-investment"] })),
    ClubForbiddenError,
    "6.5 社团管理员不可管理管理员绑定 → 403",
  );

  // ------------------------------------------------------------------
  // 7. assertCanEditContent（核心越权防护）
  // ------------------------------------------------------------------
  console.log("--- 7. assertCanEditContent ---");

  // 7.1 管理员编辑自己社团的 draft 内容 → 放行
  await expectNoThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "quant-investment", status: "draft" },
        "quant-investment",
      ),
    "7.1 管理员编辑自己社团 draft → 放行",
  );

  // 7.2 管理员编辑自己社团的 published 内容 → 409（状态冲突）
  await expectThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "quant-investment", status: "published" },
        "quant-investment",
      ),
    ClubStatusConflictError,
    "7.2 管理员编辑自己社团 published → 409",
  );

  // 7.3 内容 clubSlug 与路径 clubSlug 不一致 → 403（防路径篡改）
  await expectThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["java-tribe"] }),
        { clubSlug: "java-tribe", status: "draft" },
        "quant-investment", // 路径写的是另一个社团
      ),
    ClubForbiddenError,
    "7.3 内容 clubSlug 与路径不一致 → 403",
  );

  // 7.4 管理员 A 编辑管理员 B 社团的内容 → 403
  await expectThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "java-tribe", status: "draft" },
        "java-tribe", // 路径是 B 的社团
      ),
    ClubForbiddenError,
    "7.4 管理员A编辑B社团内容 → 403",
  );

  // 7.5 普通用户编辑任何内容 → 403
  await expectThrow(
    () =>
      assertCanEditContent(
        makeActor({}),
        { clubSlug: "quant-investment", status: "draft" },
        "quant-investment",
      ),
    ClubForbiddenError,
    "7.5 普通用户编辑内容 → 403",
  );

  // 7.6 平台管理员编辑任意社团内容 → 放行
  await expectNoThrow(
    () =>
      assertCanEditContent(
        makeActor({ role: "super_admin", roles: ["super_admin"] }),
        { clubSlug: "bricks-team", status: "draft" },
        "bricks-team",
      ),
    "7.6 平台管理员编辑任意社团 → 放行",
  );

  // 7.7 内容属于自己的社团但状态为 rejected → 放行（rejected 可编辑）
  await expectNoThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "quant-investment", status: "rejected" },
        "quant-investment",
      ),
    "7.7 管理员编辑 rejected 内容 → 放行",
  );

  // 7.8 内容属于自己的社团但状态为 offline → 放行（offline 可编辑）
  await expectNoThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "quant-investment", status: "offline" },
        "quant-investment",
      ),
    "7.8 管理员编辑 offline 内容 → 放行",
  );

  // 7.9 内容属于自己的社团但状态为 pending_review → 409（不可编辑）
  await expectThrow(
    () =>
      assertCanEditContent(
        makeActor({ managedClubSlugs: ["quant-investment"] }),
        { clubSlug: "quant-investment", status: "pending_review" },
        "quant-investment",
      ),
    ClubStatusConflictError,
    "7.9 管理员编辑 pending_review → 409",
  );

  // ------------------------------------------------------------------
  // 7.10 isClubContentReviewerRole
  // ------------------------------------------------------------------
  console.log("--- 7.10 isClubContentReviewerRole ---");

  record(
    "7.10.1 super_admin 可审核",
    isClubContentReviewerRole(makeActor({ role: "super_admin", roles: ["super_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "7.10.2 business_admin 可审核",
    isClubContentReviewerRole(makeActor({ role: "business_admin", roles: ["business_admin"] })) ? "PASS" : "FAIL",
  );
  record(
    "7.10.3 普通用户不可审核",
    !isClubContentReviewerRole(makeActor({})) ? "PASS" : "FAIL",
  );
  record(
    "7.10.4 社团管理员不可审核",
    !isClubContentReviewerRole(makeActor({ managedClubSlugs: ["quant-investment"] })) ? "PASS" : "FAIL",
  );

  // ------------------------------------------------------------------
  // 7.11 assertCanArchiveClubContent
  // ------------------------------------------------------------------
  console.log("--- 7.11 assertCanArchiveClubContent ---");

  await expectNoThrow(
    () => assertCanArchiveClubContent(makeActor({ role: "super_admin", roles: ["super_admin"] })),
    "7.11.1 super_admin 可归档 → 放行",
  );
  await expectNoThrow(
    () => assertCanArchiveClubContent(makeActor({ role: "temporary_admin", roles: ["temporary_admin"] })),
    "7.11.2 temporary_admin 可归档 → 放行",
  );
  await expectThrow(
    () => assertCanArchiveClubContent(makeActor({ role: "business_admin", roles: ["business_admin"] })),
    ClubForbiddenError,
    "7.11.3 business_admin 不可归档 → 403",
  );
  await expectThrow(
    () => assertCanArchiveClubContent(makeActor({ managedClubSlugs: ["quant-investment"] })),
    ClubForbiddenError,
    "7.11.4 社团管理员不可归档 → 403",
  );

  // ------------------------------------------------------------------
  // 8. 越权场景综合（模拟用户要求的核心安全用例）
  // ------------------------------------------------------------------
  console.log("--- 8. 越权场景综合 ---");

  // 8.1 管理员A（管 quant-investment）尝试管理 java-tribe → 403
  await expectThrow(
    () => assertCanManageClubContent(makeActor({ managedClubSlugs: ["quant-investment"] }), "java-tribe"),
    ClubForbiddenError,
    "8.1 管理员A管理B社团 → 403",
  );

  // 8.2 已解绑管理员（revoked_at 已设置，不再出现在 managedClubSlugs）→ 403
  const revokedActor = makeActor({ managedClubSlugs: [] }); // mock 解绑后不再返回该 club
  await expectThrow(
    () => assertCanManageClubContent(revokedActor, "quant-investment"),
    ClubForbiddenError,
    "8.2 已解绑管理员再操作 → 403",
  );

  // 8.3 未登录用户（无 id）→ 403
  await expectThrow(
    () => assertCanManageClubContent(makeActor({ userId: "" }), "quant-investment"),
    ClubForbiddenError,
    "8.3 未登录用户管理 → 403",
  );

  // ------------------------------------------------------------------
  // 输出测试报告
  // ------------------------------------------------------------------
  console.log("\n=== 测试报告 ===\n");
  console.log(`通过: ${passed}  失败: ${failed}  总计: ${results.length}\n`);

  if (failed > 0) {
    console.log("--- 失败明细 ---");
    for (const r of results.filter((r) => r.outcome === "FAIL")) {
      console.log(`  [FAIL] ${r.name} | ${r.detail}`);
    }
    console.log("");
    process.exitCode = 1;
  } else {
    console.log("全部通过 ✅");
  }
}

main().catch((err) => {
  console.error("测试执行异常:", err);
  process.exit(1);
});