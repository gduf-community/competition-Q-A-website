import { pgEnum } from "drizzle-orm/pg-core";

export const userStatusEnum = pgEnum("user_status", [
  "active",
  "pending_verification",
  "disabled",
]);

export const userRoleEnum = pgEnum("user_role", [
  "super_admin",
  "business_admin",
  "competition_admin",
  "analytics_viewer",
  "security_admin",
  "temporary_admin",
  "content_editor",
  "supervisor",
  "student_user",
  "club_admin",
  "teacher_user",
]);

export const roleScopeEnum = pgEnum("role_scope", [
  "global",
  "competition",
  "club",
]);

export const competitionStatusEnum = pgEnum("competition_status", [
  "draft",
  "upcoming",
  "registration_open",
  "in_progress",
  "finished",
  "previous_recording",
  "archived",
]);

export const competitionCtaTypeEnum = pgEnum("competition_cta_type", [
  "official_only",
  "official_plus_profile",
  "internal_only",
]);

export const competitionRecognitionEnum = pgEnum("competition_recognition", [
  "school_listed",
  "national_listed",
  "school_and_national",
  "unlisted",
]);

export const registrationModeEnum = pgEnum("registration_mode", [
  "individual",
  "team",
  "both",
]);

export const registrationApplyModeEnum = pgEnum("registration_apply_mode", [
  "individual",
  "team",
]);

export const registrationFormStatusEnum = pgEnum("registration_form_status", [
  "draft",
  "published",
  "archived",
]);

export const registrationFormVersionStatusEnum = pgEnum(
  "registration_form_version_status",
  ["draft", "active", "retired"],
);

export const registrationFieldScopeEnum = pgEnum("registration_field_scope", [
  "registration",
  "team_member",
]);

export const registrationStatusEnum = pgEnum("registration_status", [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "withdrawn",
  "cancelled",
]);

export const registrationRevisionActionEnum = pgEnum(
  "registration_revision_action",
  ["save_draft", "submit", "resubmit", "withdraw"],
);

export const registrationAuditActionEnum = pgEnum("registration_audit_action", [
  "submit",
  "resubmit",
  "approve",
  "reject",
  "withdraw",
  "cancel",
  "system_cancel",
]);

export const noticePriorityEnum = pgEnum("notice_priority", [
  "normal",
  "important",
  "critical",
]);

export const noticeDeliveryScopeEnum = pgEnum("notice_delivery_scope", [
  "competition",
  "global",
]);

export const noticeStatusEnum = pgEnum("notice_status", [
  "draft",
  "published",
  "withdrawn",
]);

export const attachmentVisibilityEnum = pgEnum("attachment_visibility", [
  "public",
  "admin_only",
]);

export const questionStatusEnum = pgEnum("question_status", [
  "open",
  "closed",
  "hidden",
]);

export const genderEnum = pgEnum("gender", ["male", "female", "other"]);

export const inSchoolStatusEnum = pgEnum("in_school_status", [
  "yes",
  "no",
  "graduated",
]);

export const experiencePostStatusEnum = pgEnum("experience_post_status", [
  "draft",
  "pending_review",
  "published",
  "offline",
]);

export const hallOfFameStatusEnum = pgEnum("hall_of_fame_status", [
  "invited",
  "candidate",
  "active",
  "hidden",
]);

export const hallOfFameMemberStatusEnum = pgEnum("hall_of_fame_member_status", [
  "serving",
  "honorary",
]);

export const hallOfFamePhotoRequestStatusEnum = pgEnum(
  "hall_of_fame_photo_request_status",
  ["pending", "approved", "rejected", "withdrawn"],
);

export const hallOfFameMilestoneEventTypeEnum = pgEnum(
  "hall_of_fame_milestone_event_type",
  ["inducted", "promoted"],
);

export const awardStatusEnum = pgEnum("award_status", [
  "pending",
  "approved",
  "rejected",
]);

export const awardMemberStatusEnum = pgEnum("award_member_status", [
  "pending",
  "verified",
  "removed",
]);

// ---------------------------------------------------------------------------
// 社团模块
// 社团基础信息继续由 src/lib/data/clubs.ts 静态配置提供，不迁入数据库。
// 以下表仅存储动态数据：管理员绑定、内容、联系方式、操作日志。
// ---------------------------------------------------------------------------

export const clubContentTypeEnum = pgEnum("club_content_type", [
  "recruitment",
  "activity",
  "announcement",
  "event_summary",
]);

export const clubContactTypeEnum = pgEnum("club_contact_type", [
  "advisor",
  "student_lead",
  "email",
  "wechat",
  "qq_group",
]);

export const clubContentStatusEnum = pgEnum("club_content_status", [
  "draft",
  "pending_review",
  "published",
  "rejected",
  "archived",
  "offline",
]);
