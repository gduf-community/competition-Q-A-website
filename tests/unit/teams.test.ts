import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedTeamApplicationSubmissionSchema } from "@/lib/contracts/applications";
import { createTeamSchema, TEAM_APPLICATION_STATUSES, teamReviewSchema } from "@/lib/contracts/teams";
import { assertTeamWindow, nextTeamApplicationStatus, teamScopeKey, TeamError } from "@/lib/team-policy";
import { assertCanReviewTeam, getTeamReviewScope } from "@/server/permissions/team-permissions";
import type { SessionUser } from "@/lib/auth/session";

test("confirmed teams can register for every subtrack accepted at creation", () => {
  const competitionId = "11111111-1111-4111-8111-111111111111";
  for (const length of [120, 121, 200, 201]) {
    const selectedSubTrack = "赛".repeat(length);
    const team = createTeamSchema.safeParse({ competitionId, selectedSubTrack, name: "合成队伍", description: "", recruitmentText: "", capacity: 2 });
    const request = verifiedTeamApplicationSubmissionSchema.safeParse({ competitionId, selectedSubTrack, mode: "team", teamId: competitionId, expectedTeamVersion: 1 });
    assert.equal(team.success, length <= 200);
    assert.equal(request.success, team.success, String(length));
  }
});

test("team application state graph rejects every undeclared transition", () => {
  const expected = {
    pending_leader_review: { cancel: "cancelled", expire: "expired", leader_approve: "pending_admin_review", leader_reject: "rejected_by_leader" },
    pending_admin_review: { cancel: "cancelled", expire: "expired", admin_approve: "approved", admin_reject: "rejected_by_admin" },
  } as Record<string, Record<string, string>>;
  const actions = ["cancel", "expire", "leader_approve", "leader_reject", "admin_approve", "admin_reject"] as const;
  for (const status of TEAM_APPLICATION_STATUSES) for (const action of actions) {
    const next = expected[status]?.[action];
    if (next) assert.equal(nextTeamApplicationStatus(status, action), next);
    else assert.throws(() => nextTeamApplicationStatus(status, action), TeamError);
  }
});
test("scope follows existing trimmed competition plus subtrack identity and hard deadline", () => {
  assert.equal(teamScopeKey("competition", " A "), "competition:A");
  assert.equal(teamScopeKey("competition", null), "competition:");
  const competition = { status: "registration_open", registrationMode: "team", registrationStartAt: new Date(1000), registrationEndAt: new Date(2000) };
  assert.doesNotThrow(() => assertTeamWindow(competition, new Date(1999)));
  for (const time of [999, 2000, 2001]) assert.throws(() => assertTeamWindow(competition, new Date(time)), TeamError);
  assert.throws(() => assertTeamWindow({ ...competition, registrationMode: "both" }, new Date(1500)), TeamError);
});
test("team inputs cannot set actor, membership or status and rejection requires a reason", () => {
  const body = { competitionId: "00000000-0000-4000-8000-000000000001", name: "队伍", description: "", recruitmentText: "", capacity: 2 };
  assert.equal(createTeamSchema.safeParse(body).success, true);
  for (const extra of [{ captainUserId: "forged" }, { status: "frozen" }, { members: [] }]) assert.equal(createTeamSchema.safeParse({ ...body, ...extra }).success, false);
  assert.equal(teamReviewSchema.safeParse({ action: "reject", expectedVersion: 1, reason: " " }).success, false);
});
test("review grants keep role, scope and expiry paired and deny captain separation violations", () => {
  const actor = { id: "admin", source: "authjs", registrationGrants: [
    { id: "analytics-global", role: "analytics_viewer", scopeType: "global", competitionId: null, clubSlug: null, expiresAt: null, revokedAt: null },
    { id: "scope-A", role: "competition_admin", scopeType: "competition", competitionId: "A", clubSlug: null, expiresAt: null, revokedAt: null },
  ] } satisfies Pick<SessionUser, "id" | "source" | "registrationGrants">;
  assert.deepEqual(getTeamReviewScope(actor).allowedCompetitionIds, ["A"]);
  assert.equal(assertCanReviewTeam(actor, "A", "captain").id, "scope-A");
  assert.throws(() => assertCanReviewTeam(actor, "B", "captain"), TeamError);
  assert.throws(() => assertCanReviewTeam(actor, "A", actor.id), TeamError);
  const expired = { ...actor, registrationGrants: [{ ...actor.registrationGrants[1], expiresAt: new Date(1000) }] };
  assert.throws(() => assertCanReviewTeam(expired, "A", "captain", new Date(1000)), TeamError);
});
