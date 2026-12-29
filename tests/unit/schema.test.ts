import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { generateDrizzleJson } from "drizzle-kit/api";
import * as schema from "@/lib/db/schema";
import * as usersDomain from "@/lib/db/schema/users";
import * as competitionDomain from "@/lib/db/schema/competitions";
import * as registrationDomain from "@/lib/db/schema/registrations";

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, canonical(child)])) : value;

test("domain schema retains all baseline PostgreSQL metadata and shared object identities", () => {
  const snapshot = JSON.parse(JSON.stringify(generateDrizzleJson(schema))) as Record<string, unknown>;
  delete snapshot.id;
  delete snapshot.prevId;
  const roles = (snapshot.enums as Record<string, { values: string[] }>)["public.user_role"].values;
  assert.equal(roles.pop(), "teacher_user");
  const tables = snapshot.tables as Record<string, { columns: Record<string, { type: string; notNull: boolean; default?: unknown }>; indexes: Record<string, { isUnique: boolean }>; uniqueConstraints: Record<string, { columns: string[] }>; foreignKeys: Record<string, { columnsFrom: string[]; tableTo: string; onDelete: string }>; checkConstraints: Record<string, unknown> }>;
  // #151 appends verified participant slots and identity corrections to existing submissions.
  const studentKind = tables["public.user"].columns.analytics_student_kind;
  assert.equal(studentKind.type, "varchar(16)");
  assert.equal(studentKind.notNull, true);
  assert.equal(studentKind.default, "'unknown'");
  const participants = tables["public.registration_participant"];
  assert.equal(participants.columns.participant_key.notNull, false);
  assert.equal(participants.columns.verified_student_key.type, "uuid");
  assert.equal(participants.columns.identity_trust.notNull, true);
  assert.equal(participants.columns.academic_snapshot_json.type, "jsonb");
  assert.deepEqual(participants.uniqueConstraints.registration_participant_slot_unique.columns,
    ["registration_id", "revision_no", "source_slot"]);
  assert.ok(participants.indexes.registration_participant_registration_idx);
  assert.ok(participants.indexes.registration_participant_key_time_idx);
  assert.ok(participants.indexes.registration_participant_user_idx);
  const changes = tables["public.registration_participant_identity_change"];
  assert.equal(changes.columns.participant_id.notNull, true);
  assert.equal(changes.columns.previous_identity_json.type, "jsonb");
  assert.equal(changes.columns.next_identity_json.type, "jsonb");
  assert.ok(changes.indexes.registration_participant_identity_change_idx);
  delete tables["public.user"].columns.analytics_student_kind;
  delete tables["public.registration_participant"];
  delete tables["public.registration_participant_identity_change"];
  // #152 keeps historic audit rows nullable and adds explicit windows and publication events.
  const windows = tables["public.competition_registration_window"];
  assert.equal(windows.columns.episode_id.type, "uuid");
  assert.equal(windows.columns.window_version.notNull, true);
  assert.equal(windows.columns.effective_to.notNull, false);
  assert.equal(windows.indexes.competition_registration_window_episode_version_idx.isUnique, true);
  assert.equal(windows.indexes.competition_registration_window_current_idx.isUnique, true);
  assert.ok(windows.indexes.competition_registration_window_time_idx);
  const publications = tables["public.competition_registration_publication"];
  assert.equal(publications.columns.occurred_at.type, "timestamp with time zone");
  assert.equal(publications.columns.confidence.notNull, true);
  assert.equal(publications.columns.supersedes_id.type, "uuid");
  assert.ok(publications.indexes.competition_registration_publication_time_idx);
  const auditColumns = tables["public.registration_audit_log"].columns;
  assert.equal(auditColumns.event_order.type, "bigint");
  assert.equal(auditColumns.event_order.notNull, false);
  assert.equal(auditColumns.event_order.default, "nextval('registration_audit_event_order_seq')");
  assert.equal(auditColumns.revision_no.type, "integer");
  assert.equal(auditColumns.revision_no.notNull, false);
  assert.ok(tables["public.registration_revision"].indexes.registration_revision_submit_time_idx);
  delete tables["public.competition_registration_window"];
  delete tables["public.competition_registration_publication"];
  delete auditColumns.event_order;
  delete auditColumns.revision_no;
  delete tables["public.registration_revision"].indexes.registration_revision_submit_time_idx;
  // Performance projections are additive. Verify them, then retain the original
  // metadata digest for every pre-existing object instead of replacing its baseline.
  assert.equal(tables["public.public_portal_generation"].columns.revision.type, "bigint");
  assert.equal(tables["public.rich_text_asset_projection"].columns.image_keys.type, "text[]");
  assert.ok(tables["public.security_rule_target"]);
  assert.ok(tables["public.access_policy_cache_lease"]);
  assert.equal(tables["public.user"].columns.email_masked.type, "varchar(255)");
  delete tables["public.user"].columns.email_masked;
  for (const name of ["security_events", "security_actions"]) {
    assert.ok(tables["public." + name].columns.rule_processed_at);
    delete tables["public." + name].columns.rule_processed_at;
    delete tables["public." + name].indexes[name + "_rule_pending_idx"];
  }
  for (const name of ["competition", "question"]) {
    for (const key of Object.keys(tables["public." + name].indexes)) {
      if (key.startsWith(name + "_search_") || key.startsWith(name + "_public_")) delete tables["public." + name].indexes[key];
    }
  }
  delete tables["public.public_portal_generation"];
  delete tables["public.rich_text_asset_projection"];
  delete tables["public.security_rule_target"];
  delete tables["public.access_policy_cache_lease"];
  const awardColumns = tables["public.award_certificate"].columns;
  assert.equal(awardColumns.award_scope.type, "varchar(120)");
  assert.equal(awardColumns.award_scope.notNull, true);
  assert.equal(awardColumns.award_level.notNull, true);
  assert.equal(awardColumns.award_level_text.type, "varchar(120)");
  assert.equal(awardColumns.award_year.type, "integer");
  assert.equal(awardColumns.award_year.notNull, false);
  assert.equal(awardColumns.award_scope.default, "'其他'");
  assert.equal(awardColumns.award_level.default, "'其他'");
  // #159 adds three fields and makes the original grade required; retain the older metadata baseline.
  delete awardColumns.award_scope;
  delete awardColumns.award_level_text;
  delete awardColumns.award_year;
  awardColumns.award_level.notNull = false;
  delete awardColumns.award_level.default;
  assert.equal(tables["public.user"].columns.session_version.type, "integer");
  assert.equal(tables["public.user"].columns.session_version.notNull, true);
  delete tables["public.user"].columns.session_version;
  assert.equal(tables["public.competition_team"].columns.accepts_messages.notNull, true);
  assert.equal(tables["public.competition_team"].columns.accepts_messages.default, true);
  assert.equal(tables["public.messaging_message"].columns.ciphertext.notNull, true);
  assert.equal(tables["public.messaging_report"].columns.reason_ciphertext.notNull, true);
  assert.equal(tables["public.messaging_member"].columns.read_seq.notNull, true);
  assert.equal(tables["public.messaging_audit"].columns.grant_id.notNull, true);
  const directory = tables["public.site_team_member"];
  assert.equal(directory.columns.user_id.notNull, true);
  assert.equal(directory.columns.accepts_messages.default, false);
  assert.deepEqual(Object.values(directory.uniqueConstraints).map(key => key.columns), [["user_id"]]);
  assert.ok(Object.values(directory.foreignKeys).some(key => key.tableTo === "user" && key.onDelete === "cascade"));
  assert.match(JSON.stringify(tables["public.messaging_thread"].checkConstraints), /'site'.*source_id.*owner_id/);
  delete tables["public.site_team_member"];
  for (const name of ["thread", "member", "message", "block", "audit", "report"]) {
    assert.ok(tables["public.messaging_" + name]);
    delete tables["public.messaging_" + name];
  }
  // Group enrollment adds independent entities; preserve the pre-existing schema digest.
  for (const name of ["competition_team", "team_join_application", "team_membership", "team_action_log", "team_command_receipt", "team_notification_outbox", "team_notification"]) {
    assert.ok(tables["public." + name]);
    assert.equal(tables["public." + name].columns.id.type, "uuid");
    delete tables["public." + name];
  }

  const registration = tables["public.registration"];
  assert.equal(registration.columns.team_id.type, "uuid");
  assert.equal(registration.columns.team_id.notNull, false);
  assert.equal(registration.columns.team_version.type, "integer");
  assert.equal(registration.columns.team_version.notNull, false);
  assert.equal(registration.columns.membership_source.default, "'legacy_manual'");
  assert.equal(registration.columns.membership_source.notNull, true);
  assert.equal(registration.foreignKeys.registration_team_id_competition_team_id_fk.tableTo, "competition_team");
  assert.equal(registration.foreignKeys.registration_team_id_competition_team_id_fk.onDelete, "restrict");
  assert.ok(registration.indexes.registration_team_active_unique);
  assert.ok(registration.checkConstraints.registration_verified_source_check);
  for (const name of ["team_id", "team_version", "membership_source"]) delete registration.columns[name];
  delete registration.foreignKeys.registration_team_id_competition_team_id_fk;
  delete registration.indexes.registration_team_active_unique;
  delete registration.checkConstraints.registration_verified_source_check;
  const members = tables["public.registration_team_member"];
  for (const name of ["member_user_id", "membership_id"]) {
    assert.equal(members.columns[name].type, "uuid");
    assert.equal(members.columns[name].notNull, false);
    delete members.columns[name];
  }
  assert.equal(members.foreignKeys.registration_team_member_member_user_id_user_id_fk.tableTo, "user");
  assert.equal(members.foreignKeys.registration_team_member_membership_id_team_membership_id_fk.tableTo, "team_membership");
  delete members.foreignKeys.registration_team_member_member_user_id_user_id_fk;
  delete members.foreignKeys.registration_team_member_membership_id_team_membership_id_fk;
  const receipt = tables["public.registration_command_receipt"];
  assert.equal(receipt.columns.request_hash.type, "varchar(64)");
  assert.equal(receipt.columns.registration_no.notNull, true);
  assert.ok(receipt.indexes.registration_command_receipt_key_unique);
  delete tables["public.registration_command_receipt"];
  assert.equal(Object.keys(tables).length, 50);
  for (const name of Object.keys(tables).filter(name => name.startsWith("public.official_award"))) delete tables[name];
  assert.equal(tables["public.ip_geo_mapping"].columns.ip.type, "inet");
  assert.equal(tables["public.ip_geo_mapping"].columns.local_result.type, "jsonb");
  assert.equal(tables["public.ip_geo_daily_budget"].columns.calls.notNull, true);
  // #123 only adds independent mappings/budget; keep the original tables' metadata hash.
  delete tables["public.ip_geo_mapping"];
  delete tables["public.ip_geo_daily_budget"];
  assert.equal(tables["public.competition"].columns.search_text.type, "jsonb");
  assert.equal(tables["public.competition"].columns.search_text.notNull, false);
  delete tables["public.competition"].columns.search_text;
  const minTeamSize = tables["public.competition"].columns.min_team_size;
  assert.equal(minTeamSize.type, "integer");
  assert.equal(minTeamSize.notNull, true);
  assert.equal(minTeamSize.default, 2);
  delete tables["public.competition"].columns.min_team_size;
  assert.equal(tables["public.question"].columns.search_text.type, "jsonb");
  assert.equal(tables["public.question"].columns.search_text.notNull, false);
  delete tables["public.question"].columns.search_text;
  // Two-stage photo review adds the request kind and the restore snapshot; keep the
  // original photo-request metadata hash and assert the new columns separately.
  const photoRequestColumns = tables["public.hall_of_fame_photo_request"].columns;
  assert.equal(photoRequestColumns.request_kind.type, "varchar(16)");
  assert.equal(photoRequestColumns.request_kind.default, "'initial'");
  assert.equal(photoRequestColumns.restore_photo_key.type, "varchar(512)");
  assert.equal(photoRequestColumns.restore_photo_thumb_key.type, "varchar(512)");
  delete photoRequestColumns.request_kind;
  delete photoRequestColumns.restore_photo_key;
  delete photoRequestColumns.restore_photo_thumb_key;
  const hallColumns = tables["public.hall_of_fame_entry"].columns;
  assert.equal("honor_title" in hallColumns, false);
  assert.equal(hallColumns.award_project.type, "varchar(255)");
  assert.equal(hallColumns.award_project.notNull, false);
  assert.equal(hallColumns.member_number.type, "varchar(9)");
  assert.equal(hallColumns.member_number.notNull, false);
  delete hallColumns.member_number;
  delete hallColumns.award_project;
  const noticeUpdatedByKind = tables["public.competition_notice"].columns.updated_by_kind;
  assert.equal(noticeUpdatedByKind.type, "varchar(16)");
  assert.equal(noticeUpdatedByKind.notNull, true);
  assert.equal(noticeUpdatedByKind.default, "'unknown'");
  delete tables["public.competition_notice"].columns.updated_by_kind;
  // #73 deliberately adds club revision/creation hash and audit revisions; all other metadata is retained.
  assert.equal(createHash("sha256").update(JSON.stringify(canonical(snapshot))).digest("hex"), "e44b31b1a9e9f337e697e11f3796dde860e4bc43f7a7446e8e395faf86b8e4fa");
  assert.equal(tables["public.hall_of_fame_entry"].columns.revision.notNull, true);
  assert.equal(tables["public.hall_of_fame_entry"].columns.level.notNull, false);
  assert.ok(tables["public.hall_of_fame_milestone"]);
  assert.ok(tables["public.hall_of_fame_photo_request"]);
  assert.ok(tables["public.hall_of_fame_audit_log"]);
  assert.equal(Object.keys(snapshot.tables as object).length, 41);
  assert.equal(Object.keys(snapshot.enums as object).length, 31);
  assert.equal(schema.users, usersDomain.users);
  assert.equal(schema.competitions, competitionDomain.competitions);
  assert.equal(schema.registrations, registrationDomain.registrations);
  assert.equal(schema.authSchema.usersTable, schema.users);
  assert.equal(schema.authSchema.accountsTable, schema.authAccounts);
  assert.equal(schema.authSchema.sessionsTable, schema.authSessions);
  assert.equal(schema.authSchema.verificationTokensTable, schema.authVerificationTokens);
});
