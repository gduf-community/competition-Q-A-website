import {
  canReadAnalytics,
  hasGlobalDashboardScope,
} from "@/lib/auth/authorization";
import { activeCompetitionStatuses } from "@/lib/competition-status";
import { getSessionUser } from "@/lib/auth/session";
import { withApiGuard } from "@/lib/security/api-guard";
import { jsonWithPrivateNoStore } from "@/lib/security/response-headers";
import type {
  AdminAnalyticsDistributionItem,
  AdminAnalyticsFunnelStep,
  AdminAnalyticsPayload,
  AdminAnalyticsRiskItem,
} from "@/lib/admin/analytics-types";
import { getAdminAnalyticsData } from "@/server/repositories/observability-repository";

let activeQueries = 0;
const globalAnalyticsScope = (roles: import("@/lib/types").UserRole[]) => roles.some(role => canReadAnalytics(role) && hasGlobalDashboardScope(role));

function parseDateTime(raw: string | null | undefined) {
  if (!raw || raw === "-") return undefined;
  const normalized = raw.replace(" ", "T");
  const date = new Date(normalized);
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
  let running = false;
  return withApiGuard(request, {
    scope: "api:admin:analytics", auth: true, requireCurrentAuthorization: true, redactErrorDetails: true,
    rateLimit: { namespace: "api:admin:analytics", limit: 12, windowMs: 60_000 },
    onError() {
      return jsonWithPrivateNoStore({ message: "统计查询超时或超出资源上限，请稍后重试。" }, { status: 503, headers: { "Retry-After": "5" } });
    },
  }, async ({ sessionUser }) => {
    if (!canReadAnalytics(sessionUser)) return jsonWithPrivateNoStore({ message: "Forbidden." }, { status: 403 });
    if (activeQueries >= 4) return jsonWithPrivateNoStore({ message: "统计服务繁忙，请稍后重试。" }, { status: 503, headers: { "Retry-After": "5" } });
    activeQueries++;
    running = true;
    const scopedIds = globalAnalyticsScope(sessionUser.roles) ? null : new Set(sessionUser.scopedCompetitionIds);
    const { competitions: visibleCompetitions, applications: visibleApplications, notices: visibleNotices,
      eventLogs: visibleEventLogs, totalUsers } = await getAdminAnalyticsData(scopedIds === null ? null : [...scopedIds]);
    // Authorization may change while the bounded SQL snapshot is being read.
    const current = await getSessionUser({ requireCurrentAuthorization: true });
    if (!current.id || !canReadAnalytics(current) ||
        globalAnalyticsScope(current.roles) !== (scopedIds === null) ||
        (scopedIds !== null && [...scopedIds].some(id => !current.scopedCompetitionIds.includes(id)))) {
      return jsonWithPrivateNoStore({ message: "授权已变更，请重新加载。" }, { status: 403 });
    }

    const applicationMap = new Map<string, (typeof visibleApplications)>();
    for (const app of visibleApplications) {
      const list = applicationMap.get(app.competitionId) ?? [];
      list.push(app);
      applicationMap.set(app.competitionId, list);
    }

    const eventCounter = new Map<string, number>();
    for (const event of visibleEventLogs) {
      const key = `${event.eventType}::${event.targetId ?? "_"}`;
      eventCounter.set(key, (eventCounter.get(key) ?? 0) + event.count);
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

    const endAt = competition?.registrationEndAt
      ? new Date(competition.registrationEndAt)
      : undefined;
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
    for (const app of visibleApplications) {
      collegeMap.set(app.college, (collegeMap.get(app.college) ?? 0) + 1);
      majorMap.set(app.major, (majorMap.get(app.major) ?? 0) + 1);
      gradeMap.set(app.grade, (gradeMap.get(app.grade) ?? 0) + 1);
    }
    // Statistics never return named applicant profiles. Authorized PII workflows
    // remain in the existing registration list/detail/export APIs.
    const highIntentUsers: AdminAnalyticsPayload["users"]["highIntentUsers"] = [];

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
    ).reduce((sum, event) => sum + event.count, 0);
    const conversionRate =
      noticeCenterViews > 0
        ? round((notificationClicks / noticeCenterViews) * 100, 1)
        : 0;

    const payload: AdminAnalyticsPayload = {
      generatedAt: new Date().toISOString(),
      scope: scopedIds === null ? "global" : "competition_scoped",
      assumptions: [
        "看板指标仅基于业务数据与站内埋点统计。",
        "统计不返回具名用户意向；受限赛事不包含无法归属的全站事件。",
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
          scopedIds === null
            ? totalUsers
            : new Set(visibleApplications.map((item) => item.applicantKey)).size,
        activeApplicants: new Set(visibleApplications.map((item) => item.applicantKey)).size,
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

    const json = JSON.stringify(payload);
    if (Buffer.byteLength(json) > 1024 * 1024) throw new Error("Analytics response limit exceeded");
    return jsonWithPrivateNoStore(payload);
  }).finally(() => { if (running) activeQueries--; });
}
