import assert from "node:assert/strict";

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
const { toNextStatus } = await import(
  "../src/server/services/application-status-service.ts"
);
const {
  isCompatibleSecurityActionTarget,
  isValidSecurityTargetValue,
} = await import("../src/lib/security/security-action-policy.ts");

function run(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}`);
    throw error;
  }
}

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
