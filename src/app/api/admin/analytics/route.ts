import { NextResponse } from "next/server";

import {
  canReadAnalytics,
  hasGlobalDashboardScope,
} from "@/lib/auth/authorization";
import { activeCompetitionStatuses } from "@/lib/competition-status";
import { getSessionUser } from "@/lib/auth/session";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import { reportApiError, reportEvent } from "@/lib/server/observability";
import type { ApplicationRecord } from "@/lib/types";
import type {
  AdminAnalyticsDistributionItem,
  AdminAnalyticsFunnelStep,
  AdminAnalyticsPayload,
  AdminAnalyticsRiskItem,
} from "@/lib/admin/analytics-types";
import { listEventLogs } from "@/server/repositories/observability-repository";
import { listApplications } from "@/server/repositories/application-repository";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { listNotices } from "@/server/repositories/notice-repository";
import { listAdminUsers } from "@/server/repositories/user-repository";

function parseDateTime(raw: string | null | undefined) {
  if (!raw || raw === "-") return undefined;
  const normalized = raw.replace(" ", "T");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return undefined;
  return date;
}

function parseWindowEndDate(windowLabel: string | undefined) {
  if (!windowLabel) return undefined;
  const matches = windowLabel.match(/\d{4}-\d{2}-\d{2}/g);
  if (!matches || matches.length === 0) return undefined;
  const candidate = matches[matches.length - 1];
  const date = new Date(`${candidate}T23:59:59`);
  if (Number.isNaN(date.getTime())) return undefined;
  return date;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits = 0) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function toDistribution(source: Map<string, number>) {
  return [...source.entries()]
    .map<AdminAnalyticsDistributionItem>(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);
}

function buildFunnelStep(
  key: string,
  label: string,
  count: number,
  top: number,
  prev?: number,
): AdminAnalyticsFunnelStep {
  return {
    key,
    label,
    count,
    rateFromPrev: prev && prev > 0 ? round((count / prev) * 100, 1) : 100,
    rateFromTop: top > 0 ? round((count / top) * 100, 1) : 0,
  };
}

function riskByDeadline(daysToDeadline: number) {
  if (daysToDeadline <= 3) return 0.95;
  if (daysToDeadline <= 7) return 0.75;
  if (daysToDeadline <= 14) return 0.45;
  if (daysToDeadline <= 30) return 0.2;
  return 0.08;
}

function formatMonthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function monthLabel(monthKey: string) {
  const [, month] = monthKey.split("-");
  return `${Number(month)}月`;
}

export async function GET(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser.id) {
      return NextResponse.json({ message: "Unauthorized." }, { status: 401 });
    }
    if (!canReadAnalytics(sessionUser)) {
      return NextResponse.json({ message: "Forbidden." }, { status: 403 });
    }

    await reportEvent({
      userId: sessionUser.id,
      eventType: "view_admin_analytics",
      targetType: "admin_page",
      targetId: "analytics",
      sourcePage: "/api/admin/analytics",
      metadata: {
        role: sessionUser.role,
      },
    });

    const [competitions, applications, notices, users, rawEventLogs] =
      await Promise.all([
        listCompetitions(),
        listApplications(),
        listNotices(),
        listAdminUsers(),
        listEventLogs({
          from: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000),
        }),
      ]);

    const scopedIds =
      hasGlobalDashboardScope(sessionUser)
        ? null
        : new Set(sessionUser.scopedCompetitionIds);

    const visibleCompetitions =
      scopedIds === null
        ? competitions
        : competitions.filter((item) => scopedIds.has(item.id));

    const visibleApplications =
      scopedIds === null
        ? applications
        : applications.filter((item) => scopedIds.has(item.competitionId));

    const visibleNotices =
      scopedIds === null
        ? notices
        : notices.filter(
            (item) => item.competitionId != null && scopedIds.has(item.competitionId),
          );

    const visibleEventLogs =
      scopedIds === null
        ? rawEventLogs
        : rawEventLogs.filter((item) => {
            if (item.targetType !== "competition" || !item.targetId) return true;
            return scopedIds.has(item.targetId);
          });

    const applicationMap = new Map<string, ApplicationRecord[]>();
    for (const app of visibleApplications) {
      const list = applicationMap.get(app.competitionId) ?? [];
      list.push(app);
      applicationMap.set(app.competitionId, list);
    }

    const eventCounter = new Map<string, number>();
    for (const event of visibleEventLogs) {
      const key = `${event.eventType}::${event.targetId ?? "_"}`;
      eventCounter.set(key, (eventCounter.get(key) ?? 0) + 1);
    }

    const scopedEventCount = (eventType: string, targetId?: string | null) =>
      eventCounter.get(`${eventType}::${targetId ?? "_"}`) ?? 0;

    const competitionRanking = visibleCompetitions.map((competition) => {
      const related = applicationMap.get(competition.id) ?? [];
      const registrations = related.length;
      const approved = related.filter((item) => item.status === "approved").length;

      const detailViews = scopedEventCount(
        "view_competition_detail",
        competition.id,
      );
      const registerClicks =
        scopedEventCount("click_register_button", competition.id) +
        scopedEventCount("click_competition_register", competition.id);

      const heatScore = round(detailViews * 0.45 + registerClicks * 0.35 + approved * 14);
      const conversionRate =
        registerClicks > 0 ? round((registrations / registerClicks) * 100, 1) : 0;

      return {
        competitionId: competition.id,
        title: competition.title,
        category: competition.category,
        status: competition.status,
        registrations,
        approved,
        detailViews,
        registerClicks,
        heatScore,
        conversionRate,
      };
    });

    competitionRanking.sort((a, b) => b.heatScore - a.heatScore);

    const statusMap = new Map<string, number>();
    const categoryMap = new Map<string, number>();
    for (const competition of visibleCompetitions) {
      statusMap.set(competition.status, (statusMap.get(competition.status) ?? 0) + 1);
      categoryMap.set(
        competition.category,
        (categoryMap.get(competition.category) ?? 0) + 1,
      );
    }

    const monthMap = new Map<string, number>();
    for (const application of visibleApplications) {
      const parsed = parseDateTime(application.submittedAt);
      if (!parsed) continue;
      const key = formatMonthKey(parsed);
      monthMap.set(key, (monthMap.get(key) ?? 0) + 1);
    }

    const registrationTrend = [...monthMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-6)
      .map(([month, value]) => ({
        period: monthLabel(month),
        value,
      }));

    const now = Date.now();
    const riskItems = competitionRanking.map<AdminAnalyticsRiskItem>((item) => {
    const competition = visibleCompetitions.find((row) => row.id === item.competitionId);
    const pendingReviews = (
      applicationMap.get(item.competitionId) ?? []
    ).filter((entry) => entry.status === "submitted").length;

    const endAt = parseWindowEndDate(competition?.registrationWindow);
    const daysToDeadline =
      endAt === undefined
        ? 30
        : Math.floor((endAt.getTime() - now) / (24 * 60 * 60 * 1000));

    const targetRegistrations = competition?.registrationMode === "team" ? 18 : 30;
    const registrationShortfall = clamp(
      (targetRegistrations - item.registrations) / targetRegistrations,
      0,
      1,
    );
    const detailTarget = targetRegistrations * 8;
    const detailShortfall = clamp(
      (detailTarget - item.detailViews) / detailTarget,
      0,
      1,
    );
    const deadlineRisk = riskByDeadline(daysToDeadline);
    const pendingPressure = clamp(
      pendingReviews / Math.max(targetRegistrations * 0.5, 1),
      0,
      1,
    );

    const riskScore = round(
      (0.35 * deadlineRisk +
        0.3 * registrationShortfall +
        0.2 * detailShortfall +
        0.15 * pendingPressure) *
        100,
      1,
    );

    let riskLevel: AdminAnalyticsRiskItem["riskLevel"] = "low";
    if (riskScore >= 70) riskLevel = "high";
    else if (riskScore >= 45) riskLevel = "medium";

    const reasons: string[] = [];
    if (daysToDeadline <= 3) reasons.push("距离报名截止不足 3 天");
    else if (daysToDeadline <= 7) reasons.push("距离报名截止不足 7 天");
    if (registrationShortfall >= 0.35) reasons.push("当前报名规模低于预期");
    if (detailShortfall >= 0.3) reasons.push("详情曝光不足，转化链路偏弱");
    if (pendingReviews >= 5) reasons.push("待审核积压较多");
    if (reasons.length === 0) reasons.push("关键指标稳定，可持续观察");

    return {
      competitionId: item.competitionId,
      title: item.title,
      status: item.status,
      registrations: item.registrations,
      pendingReviews,
      daysToDeadline,
      riskScore,
      riskLevel,
      reasons,
    };
    });
    riskItems.sort((a, b) => b.riskScore - a.riskScore);

    const highRiskCompetitions = riskItems.filter(
      (item) => item.riskLevel === "high",
    ).length;
    const mediumRiskCompetitions = riskItems.filter(
      (item) => item.riskLevel === "medium",
    ).length;

    const closedCount = visibleApplications.filter(
      (item) => item.status === "approved" || item.status === "rejected",
    );
    const approvedCount = closedCount.filter((item) => item.status === "approved").length;
    const approvalRate =
      closedCount.length > 0 ? round((approvedCount / closedCount.length) * 100, 1) : 0;

    const thisWeekSubmissions = visibleApplications.reduce((count, item) => {
      const date = parseDateTime(item.submittedAt);
      if (!date) return count;
      return now - date.getTime() <= 7 * 24 * 60 * 60 * 1000 ? count + 1 : count;
    }, 0);

    const eventHomeViews = scopedEventCount("view_home");
    const eventListViews = scopedEventCount("view_competition_list");
    const eventDetailViews = scopedEventCount("view_competition_detail");
    const eventRegisterClicks =
      scopedEventCount("click_register_button") +
      scopedEventCount("click_competition_register");
    const eventSubmitCount = scopedEventCount("submit_registration");
    const eventApprovedCount = scopedEventCount("registration_approved");
    const eventOfficialClicks = scopedEventCount("click_official_link");

    const submittedCount =
      eventSubmitCount > 0 ? eventSubmitCount : visibleApplications.length;
    const approvedTotal =
      eventApprovedCount > 0
        ? eventApprovedCount
        : visibleApplications.filter((item) => item.status === "approved").length;
    const registerClicks = eventRegisterClicks;
    const detailViews = eventDetailViews;
    const listViews = eventListViews;
    const homeViews = eventHomeViews;
    const officialClicks = eventOfficialClicks;

    const funnelTop = homeViews;
    const funnel = [
      buildFunnelStep("home", "首页访问", homeViews, funnelTop),
      buildFunnelStep("list", "比赛列表访问", listViews, funnelTop, homeViews),
      buildFunnelStep("detail", "详情页访问", detailViews, funnelTop, listViews),
      buildFunnelStep("register_click", "报名按钮点击", registerClicks, funnelTop, detailViews),
      buildFunnelStep("submit", "报名提交", submittedCount, funnelTop, registerClicks),
      buildFunnelStep("approved", "审核通过", approvedTotal, funnelTop, submittedCount),
      buildFunnelStep(
        "official_click",
        "官网报名点击",
        officialClicks,
        funnelTop,
        approvedTotal,
      ),
    ];

    const collegeMap = new Map<string, number>();
    const majorMap = new Map<string, number>();
    const gradeMap = new Map<string, number>();
    const userIntentMap = new Map<
      string,
      {
        name: string;
        college: string;
        major: string;
        attempts: number;
        approved: number;
        latestStatus: string;
        latestAt?: number;
      }
    >();

    for (const app of visibleApplications) {
      collegeMap.set(app.college, (collegeMap.get(app.college) ?? 0) + 1);
      majorMap.set(app.major, (majorMap.get(app.major) ?? 0) + 1);
      gradeMap.set(app.grade, (gradeMap.get(app.grade) ?? 0) + 1);

      const parsed = parseDateTime(app.submittedAt)?.getTime();
      const current = userIntentMap.get(app.applicantName) ?? {
        name: app.applicantName,
        college: app.college,
        major: app.major,
        attempts: 0,
        approved: 0,
        latestStatus: app.status,
        latestAt: parsed,
      };

      current.attempts += 1;
      if (app.status === "approved") current.approved += 1;
      if (parsed && (!current.latestAt || parsed >= current.latestAt)) {
        current.latestAt = parsed;
        current.latestStatus = app.status;
        current.college = app.college;
        current.major = app.major;
      }
      userIntentMap.set(app.applicantName, current);
    }

    const highIntentUsers = [...userIntentMap.values()]
      .filter((item) => item.approved === 0 && item.attempts >= 1)
      .sort((a, b) => b.attempts - a.attempts)
      .slice(0, 6)
      .map((item) => ({
        name: item.name,
        college: item.college,
        major: item.major,
        attempts: item.attempts,
        latestStatus: item.latestStatus,
      }));

    const publishedNotices = visibleNotices.filter(
      (item) => item.status === "published",
    );
    publishedNotices.sort((a, b) => {
      const bTime = parseDateTime(b.publishedAt)?.getTime() ?? 0;
      const aTime = parseDateTime(a.publishedAt)?.getTime() ?? 0;
      return bTime - aTime;
    });

    const notificationEffects = publishedNotices.slice(0, 8).map((notice) => {
      const publishedAt = parseDateTime(notice.publishedAt);
      if (!publishedAt || !notice.competitionId) {
        return {
          noticeId: notice.id,
          title: notice.title,
          competition: notice.competition || "全局通知",
          within24h: 0,
          within72h: 0,
        };
      }

      const relatedApps = applicationMap.get(notice.competitionId) ?? [];
      const from = publishedAt.getTime();
      const to24h = from + 24 * 60 * 60 * 1000;
      const to72h = from + 72 * 60 * 60 * 1000;

      let within24h = 0;
      let within72h = 0;
      for (const app of relatedApps) {
        const timestamp = parseDateTime(app.submittedAt)?.getTime();
        if (!timestamp || timestamp < from) continue;
        if (timestamp <= to24h) within24h += 1;
        if (timestamp <= to72h) within72h += 1;
      }

      return {
        noticeId: notice.id,
        title: notice.title,
        competition: notice.competition || "全局通知",
        within24h,
        within72h,
      };
    });

    const publishedCount = publishedNotices.length;
    const draftCount = visibleNotices.filter((item) => item.status === "draft").length;
    const withdrawnCount = visibleNotices.filter(
      (item) => item.status === "withdrawn",
    ).length;
    const noticeCenterViews = scopedEventCount("view_notification", "published");
    const notificationClicks = visibleEventLogs.filter(
      (event) => event.eventType === "click_notification_competition",
    ).length;
    const conversionRate =
      noticeCenterViews > 0
        ? round((notificationClicks / noticeCenterViews) * 100, 1)
        : 0;

    const payload: AdminAnalyticsPayload = {
      generatedAt: new Date().toISOString(),
      scope: scopedIds === null ? "global" : "competition_scoped",
      assumptions: [
        "看板指标仅基于业务数据与站内埋点统计。",
        "通知触达效果基于通知浏览与通知内赛事入口点击记录统计。",
        "风险预警按截止临近、报名缺口、曝光不足、审核积压四个因子计算。",
      ],
      methodology: {
        heatScore: {
          formula: "热度分 = 详情访问量 × 0.45 + 报名按钮点击量 × 0.35 + 审核通过报名数 × 14",
          factors: [
            "详情访问量反映赛事曝光强度。",
            "报名按钮点击量反映学生报名意愿。",
            "审核通过报名数用于放大真实转化结果。",
          ],
        },
        riskScore: {
          formula:
            "风险分 = （截止临近系数 × 35% + 报名缺口系数 × 30% + 曝光不足系数 × 20% + 审核积压系数 × 15%）× 100",
          factors: [
            "截止越近、报名仍不足，风险越高。",
            "详情曝光不足说明赛事传播链路偏弱。",
            "待审核积压越多，说明管理负载和业务响应风险越高。",
          ],
        },
      },
      overview: {
        competitions: visibleCompetitions.length,
        activeCompetitions: visibleCompetitions.filter((item) =>
          activeCompetitionStatuses.has(item.status),
        ).length,
        applications: visibleApplications.length,
        pendingReviews: visibleApplications.filter((item) => item.status === "submitted")
          .length,
        approvalRate,
        publishedNotices: publishedCount,
        thisWeekSubmissions,
        highRiskCompetitions,
        mediumRiskCompetitions,
      },
      competitions: {
        ranking: competitionRanking,
        statusDistribution: toDistribution(statusMap),
        categoryDistribution: toDistribution(categoryMap),
        registrationTrend,
      },
      funnel,
      users: {
        totalUsers:
          hasGlobalDashboardScope(sessionUser)
            ? users.length
            : new Set(visibleApplications.map((item) => item.applicantName)).size,
        activeApplicants: new Set(visibleApplications.map((item) => item.applicantName)).size,
        byCollege: toDistribution(collegeMap).slice(0, 8),
        byMajor: toDistribution(majorMap).slice(0, 8),
        byGrade: toDistribution(gradeMap),
        highIntentUsers,
      },
      notifications: {
        publishedCount,
        draftCount,
        withdrawnCount,
        estimatedReadUsers: noticeCenterViews,
        estimatedClicks: notificationClicks,
        conversionRate,
        effects: notificationEffects,
      },
      risk: {
        high: highRiskCompetitions,
        medium: mediumRiskCompetitions,
        low: riskItems.filter((item) => item.riskLevel === "low").length,
        items: riskItems,
      },
    };

    return jsonWithPrivateNoStore(payload);
  } catch (error) {
    await reportApiError(error, {
      scope: "api:admin:analytics",
      request,
      statusCode: 500,
    });
    return NextResponse.json(
      { message: "加载数据看板失败，请稍后重试。" },
      { status: 500 },
    );
  }
}
