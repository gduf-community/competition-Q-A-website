import type { DataRow } from "./sql-console-catalog";
import type { SessionUser } from "@/lib/auth/session";
import { hasGlobalDashboardScope } from "@/lib/auth/authorization";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { listApplications } from "@/server/repositories/application-repository";
import { listNotices } from "@/server/repositories/notice-repository";
import { hashStableKey } from "./sql-console-catalog";
import { listQuestionsByCompetition } from "@/server/repositories/question-repository";
import { listAnswersByQuestion } from "@/server/repositories/answer-repository";
import { listCommentsByQuestion } from "@/server/repositories/question-comment-repository";
import { isDemoDataEnabled } from "@/lib/db/config";
import { listForReview as listExperiencePostsForReview } from "@/server/repositories/experience-post-repository";
import { listAllAdmin as listHallOfFameEntries } from "@/server/repositories/hall-of-fame-repository";
import { listAwardsForReview } from "@/server/repositories/award-showcase-repository";
import { listEventLogs, listApiErrorLogs } from "@/server/repositories/observability-repository";
import { listSituationAccessLogs } from "@/server/repositories/security-situation-repository";
import { listSecurityEvents, listSecurityAlerts } from "@/server/repositories/security-repository";

import { assertSqlConsoleRowBudget } from "./sql-console-query";

const DATA_LOOKBACK_DAYS = 180;

type TableLoader = (input: SqlConsoleContext) => Promise<DataRow[]>;

interface SqlConsoleContext {
  sessionUser: SessionUser;
  scopedCompetitionIds: Set<string> | null;
}

const sqlConsoleLoaders: Record<string, TableLoader> = {
  analytics_competitions: loadAnalyticsCompetitions,
  analytics_registration_summary: loadAnalyticsRegistrationSummary,
  analytics_notice_summary: loadAnalyticsNoticeSummary,
  analytics_qa_summary: loadAnalyticsQaSummary,
  analytics_content_summary: loadAnalyticsContentSummary,
  analytics_event_summary: loadAnalyticsEventSummary,
  ops_error_summary: loadOpsErrorSummary,
  security_access_summary: loadSecurityAccessSummary,
};

function normalizeDateLike(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-" || !/\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return null;
  }
  const date = new Date(trimmed.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function buildSqlConsoleContext(sessionUser: SessionUser): SqlConsoleContext {
  return {
    sessionUser,
    scopedCompetitionIds: hasGlobalDashboardScope(sessionUser)
      ? null
      : new Set(sessionUser.scopedCompetitionIds),
  };
}

function isRowInCompetitionScope(
  scopedCompetitionIds: Set<string> | null,
  competitionId: string | null | undefined,
) {
  if (scopedCompetitionIds === null) {
    return true;
  }
  if (!competitionId) {
    return false;
  }
  return scopedCompetitionIds.has(competitionId);
}

async function loadAnalyticsCompetitions(input: SqlConsoleContext) {
  const [competitions, applications, notices] = await Promise.all([
    listCompetitions(),
    listApplications(),
    listNotices(),
  ]);

  const visibleCompetitions = competitions.filter((item) =>
    isRowInCompetitionScope(input.scopedCompetitionIds, item.id),
  );

  return visibleCompetitions.map<DataRow>((competition) => {
    const relatedApplications = applications.filter(
      (item) => item.competitionId === competition.id,
    );
    const relatedNotices = notices.filter((item) => item.competitionId === competition.id);
    return {
      competition_id: hashStableKey(competition.id),
      slug: competition.id,
      title: competition.title,
      category: competition.category,
      status: competition.status,
      department: competition.department,
      registration_mode: competition.registrationMode,
      registration_start_at: competition.registrationStartAt ?? null,
      registration_end_at: competition.registrationEndAt ?? null,
      event_start_at: competition.eventStartAt ?? null,
      event_end_at: competition.eventEndAt ?? null,
      registration_count: relatedApplications.length,
      approved_count: relatedApplications.filter((item) => item.status === "approved").length,
      pending_count: relatedApplications.filter((item) => item.status === "submitted").length,
      notice_count: relatedNotices.length,
      created_at: null,
    };
  });
}

async function loadAnalyticsRegistrationSummary(input: SqlConsoleContext) {
  const applications = await listApplications();
  return applications
    .filter((item) => isRowInCompetitionScope(input.scopedCompetitionIds, item.competitionId))
    .map<DataRow>((item) => ({
      registration_id: hashStableKey(item.id),
      registration_no: item.id,
      competition_id: hashStableKey(item.competitionId),
      competition_title: item.competitionTitle,
      college: item.college,
      major: item.major,
      grade: item.grade,
      mode: item.mode,
      status: item.status,
      submitted_at: normalizeDateLike(item.submittedAt),
    }));
}

async function loadAnalyticsNoticeSummary(input: SqlConsoleContext) {
  const notices = await listNotices();
  return notices
    .filter((item) => {
      if (item.competitionId == null) {
        return input.scopedCompetitionIds === null;
      }
      return isRowInCompetitionScope(input.scopedCompetitionIds, item.competitionId);
    })
    .map<DataRow>((item) => ({
      notice_id: hashStableKey(item.id),
      competition_id: item.competitionId ? hashStableKey(item.competitionId) : null,
      competition_title: item.competition || "全局通知",
      title: item.title,
      status: item.status,
      priority: item.priority,
      delivery_scope: item.deliveryScope,
      allow_popup: item.allowPopup,
      published_at: normalizeDateLike(item.publishedAt),
      expires_at: normalizeDateLike(item.expiresAt ?? undefined),
      updated_at: normalizeDateLike(item.updatedAt),
    }));
}

async function loadAnalyticsQaSummary(input: SqlConsoleContext) {
  const competitions = await listCompetitions();
  const visibleCompetitions = competitions.filter((item) =>
    isRowInCompetitionScope(input.scopedCompetitionIds, item.id),
  );

  const groupedRows = await Promise.all(
    visibleCompetitions.map(async (competition) => {
      const questions = await listQuestionsByCompetition(competition.id, {
        includeHidden: true,
      });

      const rows = await Promise.all(
        questions.map(async (question) => {
          const [answers, comments] = await Promise.all([
            listAnswersByQuestion(question.id),
            listCommentsByQuestion(question.id),
          ]);

          const sortedAnswers = [...answers].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          const lastAnswer = sortedAnswers.length > 0 ? sortedAnswers[sortedAnswers.length - 1] : null;
          return {
            question_id: hashStableKey(question.id),
            competition_id: hashStableKey(question.competitionId),
            competition_title: competition.title,
            question_status: question.status,
            is_pinned: question.isPinned,
            answer_count: answers.length,
            accepted_answer_count: answers.filter((item) => item.isAccepted).length,
            comment_count: comments.length,
            created_at: normalizeDateLike(question.createdAt),
            last_answer_at: normalizeDateLike(lastAnswer?.createdAt),
          } satisfies DataRow;
        }),
      );

      return rows;
    }),
  );

  return groupedRows.flat();
}

async function loadAnalyticsContentSummary(input: SqlConsoleContext) {
  if (isDemoDataEnabled()) {
    return [] as DataRow[];
  }

  const [experiencePosts, hallOfFameEntries, awards] = await Promise.all([
    listExperiencePostsForReview().catch(() => []),
    listHallOfFameEntries().catch(() => []),
    listAwardsForReview().catch(() => []),
  ]);

  const experienceRows = experiencePosts
    .filter((item) => isRowInCompetitionScope(input.scopedCompetitionIds, item.competitionId))
    .map<DataRow>((item) => ({
      content_type: "experience_post",
      entry_id: hashStableKey(item.id),
      competition_title: item.competitionTitle,
      award_level: item.awardLevel,
      status: item.status,
      user_college: null,
      has_review_comment: Boolean(item.reviewComment),
      published_at: item.publishedAt ? item.publishedAt.toISOString() : null,
      reviewed_at: null,
      created_at: item.createdAt.toISOString(),
    }));

  const hallRows =
    input.scopedCompetitionIds === null
      ? hallOfFameEntries.map<DataRow>((item) => ({
          content_type: "hall_of_fame",
          entry_id: hashStableKey(item.id),
          competition_title: null,
          award_level: item.tag,
          status: item.status,
          user_college: item.college,
          has_review_comment: Boolean(item.adminBio),
          published_at: null,
          reviewed_at: null,
          created_at: item.createdAt.toISOString(),
        }))
      : [];

  const awardRows = awards
    .filter((item) => isRowInCompetitionScope(input.scopedCompetitionIds, item.competitionId))
    .map<DataRow>((item) => ({
      content_type: "award_certificate",
      entry_id: hashStableKey(item.id),
      competition_title: item.competitionTitle,
      award_level: item.awardLevel,
      status: item.status,
      user_college: null,
      has_review_comment: Boolean(item.reviewComment),
      published_at: null,
      reviewed_at: normalizeDateLike(item.createdAt),
      created_at: normalizeDateLike(item.createdAt),
    }));

  return [...experienceRows, ...hallRows, ...awardRows];
}

async function loadAnalyticsEventSummary(input: SqlConsoleContext) {
  const events = await listEventLogs({
    from: new Date(Date.now() - DATA_LOOKBACK_DAYS * 24 * 60 * 60 * 1000),
  });

  return events
    .filter((item) => {
      if (input.scopedCompetitionIds === null) {
        return true;
      }
      if (item.targetType !== "competition" || !item.targetId) {
        return false;
      }
      return input.scopedCompetitionIds.has(item.targetId);
    })
    .map<DataRow>((item) => ({
      event_id: hashStableKey(item.id),
      event_type: item.eventType,
      target_type: item.targetType,
      target_id: item.targetId ? hashStableKey(item.targetId) : null,
      source_page: item.sourcePage,
      created_at: normalizeDateLike(item.createdAt),
    }));
}

async function loadOpsErrorSummary() {
  if (isDemoDataEnabled()) {
    return [] as DataRow[];
  }

  const rows = await listApiErrorLogs(200);
  return rows.map<DataRow>((item) => ({
    error_id: hashStableKey(item.id),
    scope: item.scope,
    method: item.method,
    path: item.path,
    status_code: item.statusCode,
    error_name: item.errorName,
    created_at: normalizeDateLike(item.createdAt),
  }));
}

async function loadSecurityAccessSummary() {
  if (isDemoDataEnabled()) {
    return [] as DataRow[];
  }

  const [accessLogs, securityEvents, securityAlerts] = await Promise.all([
    listSituationAccessLogs({ pageSize: 120 }),
    listSecurityEvents({ pageSize: 120 }),
    listSecurityAlerts({ pageSize: 80 }),
  ]);

  const accessRows = accessLogs.items.map<DataRow>((item) => ({
    source_type: "access_log",
    record_id: hashStableKey(String(item.id)),
    event_key: item.path ?? "access",
    risk_level: item.riskLevel,
    status: item.isBlocked ? "blocked" : "allowed",
    path: item.path,
    country: item.country,
    province: item.province,
    city: item.city,
    is_guangdong: item.isGuangdong,
    is_whitelisted: item.isWhitelisted,
    is_blocked: item.isBlocked,
    created_at: normalizeDateLike(item.createdAt),
  }));

  const eventRows = securityEvents.items.map<DataRow>((item) => ({
    source_type: "security_event",
    record_id: hashStableKey(item.id),
    event_key: item.eventType,
    risk_level: item.severity,
    status: item.status == null ? null : String(item.status),
    path: item.path,
    country: null,
    province: null,
    city: null,
    is_guangdong: null,
    is_whitelisted: null,
    is_blocked: null,
    created_at: normalizeDateLike(item.createdAt),
  }));

  const alertRows = securityAlerts.items.map<DataRow>((item) => ({
    source_type: "security_alert",
    record_id: hashStableKey(item.id),
    event_key: item.alertType,
    risk_level: item.severity,
    status: item.status,
    path: null,
    country: null,
    province: null,
    city: null,
    is_guangdong: null,
    is_whitelisted: null,
    is_blocked: null,
    created_at: normalizeDateLike(item.createdAt),
  }));

  return [...accessRows, ...eventRows, ...alertRows];
}

function qualifyRow(tableName: string, row: DataRow) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [`${tableName}.${key}`, value]),
  ) as DataRow;
}

export async function loadQualifiedTableRows(
  tableName: string,
  context: SqlConsoleContext,
) {
  const loader = sqlConsoleLoaders[tableName];
  if (!loader) {
    throw new Error(`未找到 ${tableName} 的安全数据加载器。`);
  }
  const rows = await loader(context);
  // This bounds qualification; repository fetches retain their existing limits.
  assertSqlConsoleRowBudget(rows.length);
  return rows.map((row) => qualifyRow(tableName, row));
}

