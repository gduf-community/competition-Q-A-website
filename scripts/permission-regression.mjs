import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const {
  assertCanEditCompetitionContent,
  assertCanManageCompetitions,
  assertCanReviewApplications,
} = await import("../src/server/permissions/competition-permissions.ts");
const {
  canAccessDashboard,
  canDeleteUsers,
  canManageUserRoles,
  canReadUserManagement,
} = await import("../src/lib/auth/authorization.ts");
const { hasPermission } = await import("../src/lib/admin-search/config.ts");
const { getSessionCapabilities } = await import("../src/lib/auth/session-capabilities.ts");
const teacherCapabilities = getSessionCapabilities("teacher_user");
for (const [name, allowed] of Object.entries(teacherCapabilities)) {
  if (name.startsWith("can")) assert.equal(allowed, false, name);
}
const { toNextStatus } = await import(
  "../src/server/services/application-status-service.ts"
);
const scopedClubCapabilities = getSessionCapabilities({ role: "student_user", roles: ["club_admin"], scopedClubSlugs: ["synthetic-club"] });
assert.equal(scopedClubCapabilities.canAccessDashboard, true);
assert.equal(scopedClubCapabilities.canAccessClubManagement, true);
for (const name of ["canReadAnalytics", "canReadUserManagement", "canManageUserRoles", "canManageSecurityCenter", "canManageCompetitions", "canReadRegistrationPII"]) assert.equal(scopedClubCapabilities[name], false);
assert.equal(getSessionCapabilities({ role: "student_user", roles: ["club_admin"], scopedClubSlugs: [] }).canAccessDashboard, false);
const {
  isCompatibleSecurityActionTarget,
  isValidSecurityTargetValue,
} = await import("../src/lib/security/security-action-policy.ts");
const { neutralizeSpreadsheetCell } = await import(
  "../src/lib/security/spreadsheet.ts"
);
const { sanitizeRichTextHtml, sanitizeRichTextImageSrc } = await import(
  "../src/lib/security/html-sanitize.ts"
);
const { hashEmailVerificationCode } = await import(
  "../src/lib/auth/email-verification.ts"
);

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

const { assertCanExportRegistrationPII } = await import("../src/server/permissions/registration-data-permissions.ts");
run("registration PII never borrows global scope from analytics or legacy roles", () => {
  const base = { id: "actor", source: "authjs", registrationGrants: [] };
  const grant = role => ({ id: role, role, scopeType: "global", competitionId: null, clubSlug: null, expiresAt: null, revokedAt: null });
  for (const role of ["analytics_viewer", "security_admin", "supervisor", "content_editor", "temporary_admin"]) {
    assert.throws(() => assertCanExportRegistrationPII({ ...base, registrationGrants: [grant(role)] }, "A"));
  }
  const mixed = { ...base, registrationGrants: [grant("analytics_viewer"), { ...grant("competition_admin"), scopeType: "competition", competitionId: "A" }] };
  assert.doesNotThrow(() => assertCanExportRegistrationPII(mixed, "A"));
  assert.throws(() => assertCanExportRegistrationPII(mixed, "B"));
});

run("super_admin can review without scope", () => {
  assert.doesNotThrow(() => {
    assertCanReviewApplications({ role: "super_admin" }, undefined);
  });
});

run("competition_admin must provide competitionId", () => {
  assert.throws(() => {
    assertCanReviewApplications(
      {
        role: "competition_admin",
        scopedCompetitionIds: ["comp-1"],
      },
      undefined,
    );
  });
});

run("competition_admin can only review scoped competitions", () => {
  assert.doesNotThrow(() => {
    assertCanReviewApplications(
      {
        role: "competition_admin",
        scopedCompetitionIds: ["comp-1"],
      },
      "comp-1",
    );
  });

  assert.throws(() => {
    assertCanReviewApplications(
      {
        role: "competition_admin",
        scopedCompetitionIds: ["comp-1"],
      },
      "comp-2",
    );
  });
});

run("business_admin can review applications without scope restriction", () => {
  assert.doesNotThrow(() => {
    assertCanReviewApplications(
      {
        role: "business_admin",
        scopedCompetitionIds: [],
      },
      "comp-1",
    );
  });
});

run("analytics role cannot review applications", () => {
  assert.throws(() => {
    assertCanReviewApplications(
      {
        role: "analytics_viewer",
        scopedCompetitionIds: ["comp-1"],
      },
      "comp-1",
    );
  });
});

run("supervisor is read-only in admin backend", () => {
  const supervisor = { role: "supervisor", roles: ["supervisor"] };
  assert.equal(canAccessDashboard(supervisor), true);
  assert.equal(canReadUserManagement(supervisor), true);
  assert.equal(canDeleteUsers(supervisor), false);
  assert.equal(canManageUserRoles(supervisor), false);
});

run("admin search permissions honor secondary roles", () => {
  const securityUser = {
    role: "student_user",
    roles: ["student_user", "security_admin"],
  };

  assert.equal(canReadUserManagement(securityUser), true);
  assert.equal(hasPermission(securityUser, "user.search.email_exact"), true);
  assert.equal(hasPermission(securityUser, "user.view.email_plain"), false);
});

run("business_admin can edit competition content globally", () => {
  assert.doesNotThrow(() => {
    assertCanEditCompetitionContent(
      {
        role: "business_admin",
        scopedCompetitionIds: [],
      },
      "comp-1",
    );
  });
});

run("competition_admin can edit only scoped content", () => {
  assert.doesNotThrow(() => {
    assertCanEditCompetitionContent(
      {
        role: "competition_admin",
        scopedCompetitionIds: ["comp-1"],
      },
      "comp-1",
    );
  });
  assert.throws(() => {
    assertCanEditCompetitionContent(
      {
        role: "competition_admin",
        scopedCompetitionIds: [],
      },
      "comp-1",
    );
  });
});

run("competition_admin cannot manage out-of-scope competitions", () => {
  assert.throws(() => {
    assertCanManageCompetitions(
      {
        role: "competition_admin",
        scopedCompetitionIds: [],
      },
      "comp-1",
    );
  });
});

run("application status matrix rejects approved resubmission", () => {
  assert.throws(() => toNextStatus("approved", "resubmit"));
  assert.equal(toNextStatus("rejected", "resubmit"), "submitted");
  assert.throws(() => toNextStatus("cancelled", "approve"));
});

run("security action target matrix and values are constrained", () => {
  assert.equal(isCompatibleSecurityActionTarget("allow_ip", "ip"), true);
  assert.equal(isCompatibleSecurityActionTarget("allow_ip", "user"), false);
  assert.equal(isCompatibleSecurityActionTarget("review_user", "user"), true);
  assert.equal(isValidSecurityTargetValue("ip", "192.0.2.10/32"), true);
  assert.equal(isValidSecurityTargetValue("ip", "not-an-ip"), false);
  assert.equal(
    isValidSecurityTargetValue("user", "123e4567-e89b-42d3-a456-426614174000"),
    true,
  );
  assert.equal(isValidSecurityTargetValue("user", "USR-001"), false);
});

console.log("Permission regression checks completed.");

// ---------------------------------------------------------------------------
// 社团权限（club-permissions.ts）
// 新增社团权限体系时未补充任何回归测试，这里至少覆盖：
//   1. 次要平台角色（role=student_user, roles 含 business_admin）
//   2. 普通用户的 scoped club_admin（仅限自己绑定的社团）
//   3. 跨社团访问拒绝
//   4. 已撤销绑定（binding 不在 scopedClubSlugs 内）
//   5. 审核权限（business_admin 可审核，普通 club_admin 不可）
//   6. 上传权限所依赖的平台管理员判断（isPlatformAdminRole）
// ---------------------------------------------------------------------------

const {
  assertCanArchiveClubContent,
  assertCanEditContent,
  assertCanManageClubAdmins,
  assertCanManageClubContent,
  assertCanReviewClubContent,
  buildClubPermissionActor,
  isClubContentReviewerRole,
  isClubManager,
  isPlatformAdminRole,
} = await import("../src/server/permissions/club-permissions.ts");

run("global club management honors secondary roles but excludes business_admin", () => {
  assert.equal(
    isPlatformAdminRole({ role: "student_user", roles: ["temporary_admin"] }),
    true,
  );
  assert.equal(isPlatformAdminRole({ role: "business_admin" }), false);
  assert.equal(isPlatformAdminRole({ role: "student_user" }), false);
});

run("spreadsheet cells neutralize formula prefixes", () => {
  assert.equal(neutralizeSpreadsheetCell("=1+1"), "'=1+1");
  assert.equal(neutralizeSpreadsheetCell("  @SUM(A1:A2)"), "'  @SUM(A1:A2)");
  assert.equal(neutralizeSpreadsheetCell("\t=1+1"), "'\t=1+1");
  assert.equal(neutralizeSpreadsheetCell("普通文本"), "普通文本");
});

run("rich text images only allow canonical internal upload URLs", () => {
  const internal =
    "/api/uploads?key=uploads%2Fpublic%2Fclub%2Fclub-a%2Fcover.png";
  assert.equal(sanitizeRichTextImageSrc(internal), internal);
  assert.equal(sanitizeRichTextImageSrc("https://tracker.example/pixel.gif"), null);
  assert.equal(
    sanitizeRichTextImageSrc(
      "/api/uploads?key=uploads/public/club/club-a/cover.png&next=evil",
    ),
    null,
  );
  assert.equal(
    sanitizeRichTextHtml('<p>正文</p><img src="https://tracker.example/p.gif">'),
    "<p>正文</p>",
  );
});

run("email verification codes use a keyed deterministic digest", () => {
  const code = "123456";
  const digest = hashEmailVerificationCode(code);
  assert.equal(digest, hashEmailVerificationCode(code));
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, createHash("sha256").update(code).digest("hex"));
});


const platformAdminActor = buildClubPermissionActor({
  id: "u-1",
  role: "student_user",
  roles: ["student_user", "temporary_admin"],
  scopedClubSlugs: [],
});
run("buildClubPermissionActor grants full access to platform admins regardless of binding", () => {
  assert.equal(isClubManager(platformAdminActor, "any-club"), true);
});

const scopedClubAdminActor = buildClubPermissionActor({
  id: "u-2",
  role: "student_user",
  roles: ["student_user"],
  scopedClubSlugs: ["club-a"],
});
run("scoped club_admin (student_user) can only manage their own bound club", () => {
  assert.doesNotThrow(() =>
    assertCanManageClubContent(scopedClubAdminActor, "club-a"),
  );
  assert.throws(() => assertCanManageClubContent(scopedClubAdminActor, "club-b"));
});

run("cross-club access is rejected even for a real club admin of another club", () => {
  assert.equal(isClubManager(scopedClubAdminActor, "club-a"), true);
  assert.equal(isClubManager(scopedClubAdminActor, "club-b"), false);
});

// 模拟绑定已被撤销：session 的 scopedClubSlugs 中不再包含该社团。
const revokedActor = buildClubPermissionActor({
  id: "u-4",
  role: "student_user",
  roles: ["student_user"],
  scopedClubSlugs: [],
});
run("revoked club_admin binding loses access immediately", () => {
  assert.throws(() => assertCanManageClubContent(revokedActor, "club-a"));
});

run("assertCanReviewClubContent: business_admin can review, plain club_admin cannot", () => {
  assert.equal(isClubContentReviewerRole({ role: "business_admin" }), true);
  assert.doesNotThrow(() => assertCanReviewClubContent({ role: "business_admin" }));
  assert.throws(() => assertCanReviewClubContent({ role: "student_user" }));
  assert.doesNotThrow(() =>
    assertCanReviewClubContent({ role: "student_user", roles: ["business_admin"] }),
  );
});

const unboundBusinessAdminActor = buildClubPermissionActor({
  id: "u-6",
  role: "business_admin",
  roles: ["business_admin"],
  scopedClubSlugs: [],
});
run("business_admin cannot manage arbitrary club content", () => {
  assert.equal(isClubManager(unboundBusinessAdminActor, "club-a"), false);
  assert.throws(() =>
    assertCanManageClubContent(unboundBusinessAdminActor, "club-a"),
  );
});

run("assertCanManageClubAdmins: business_admin (review-only) cannot bind admins", () => {
  assert.doesNotThrow(() => assertCanManageClubAdmins({ role: "super_admin" }));
  assert.throws(() => assertCanManageClubAdmins({ role: "business_admin" }));
});

run("business_admin cannot archive club content", () => {
  assert.doesNotThrow(() =>
    assertCanArchiveClubContent({ role: "temporary_admin" }),
  );
  assert.throws(() =>
    assertCanArchiveClubContent({ role: "business_admin" }),
  );
});

const { ClubForbiddenError, ClubStatusConflictError } = await import(
  "../src/server/errors/club-errors.ts"
);
const editableContentActor = buildClubPermissionActor({
  id: "u-5",
  role: "student_user",
  roles: ["student_user"],
  scopedClubSlugs: ["club-a"],
});
run("assertCanEditContent: non-editable status is a 409 conflict, not a 403", () => {
  assert.throws(
    () =>
      assertCanEditContent(
        editableContentActor,
        { clubSlug: "club-a", status: "archived" },
        "club-a",
      ),
    ClubStatusConflictError,
  );
  assert.throws(
    () =>
      assertCanEditContent(
        editableContentActor,
        { clubSlug: "club-a", status: "draft" },
        "club-b",
      ),
    ClubForbiddenError,
  );
  assert.doesNotThrow(() =>
    assertCanEditContent(
      editableContentActor,
      { clubSlug: "club-a", status: "draft" },
      "club-a",
    ),
  );
});

console.log("Club permission regression checks completed.");
