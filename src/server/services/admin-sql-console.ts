import { createHash } from "node:crypto";

import { listAnswersByQuestion } from "@/server/repositories/answer-repository";
import { listApplications } from "@/server/repositories/application-repository";
import { listAwardsForReview } from "@/server/repositories/award-showcase-repository";
import { listCompetitions } from "@/server/repositories/competition-repository";
import { listForReview as listExperiencePostsForReview } from "@/server/repositories/experience-post-repository";
import { listAllAdmin as listHallOfFameEntries } from "@/server/repositories/hall-of-fame-repository";
import { listNotices } from "@/server/repositories/notice-repository";
import { listApiErrorLogs, listEventLogs } from "@/server/repositories/observability-repository";
import { listCommentsByQuestion } from "@/server/repositories/question-comment-repository";
import { listQuestionsByCompetition } from "@/server/repositories/question-repository";
import { listSecurityAlerts, listSecurityEvents } from "@/server/repositories/security-repository";
import { listSituationAccessLogs } from "@/server/repositories/security-situation-repository";
import { hasGlobalDashboardScope } from "@/lib/auth/authorization";
import { normalizeUserRole } from "@/lib/auth/role-utils";
import type { SessionUser } from "@/lib/auth/session";
import { isDatabaseConfigured } from "@/lib/db/config";
import type { UserRole } from "@/lib/types";
import type {
  SqlConsoleFieldSchema,
  SqlConsoleFieldType,
  SqlConsoleJoinClause,
  SqlConsoleQueryDraft,
  SqlConsoleQueryResult,
  SqlConsoleSchemaPayload,
  SqlConsoleTableSchema,
  SqlConsoleValidationResult,
  SqlConsoleWhereCondition,
} from "@/lib/admin/sql-console-types";

const MAX_SQL_CONSOLE_LIMIT = 1000;
const DEFAULT_SQL_CONSOLE_LIMIT = 100;
const DATA_LOOKBACK_DAYS = 180;

type PrimitiveValue = string | number | boolean | null;
type DataRow = Record<string, PrimitiveValue>;
type TableLoader = (input: SqlConsoleContext) => Promise<DataRow[]>;

interface SqlConsoleContext {
  sessionUser: SessionUser;
  scopedCompetitionIds: Set<string> | null;
}

type FieldExpression =
  | {
      kind: "field";
      field: SqlConsoleFieldSchema;
      key: string;
      sql: string;
      label: string;
      type: SqlConsoleFieldType;
    }
  | {
      kind: "aggregate";
      aggregate: "count" | "count_distinct" | "sum" | "avg" | "min" | "max";
      field?: SqlConsoleFieldSchema;
      key: string;
      sql: string;
      label: string;
      type: SqlConsoleFieldType;
    };

interface PreparedJoin {
  type: "left" | "inner";
  table: SqlConsoleTableSchema;
  on: string;
  sourceField: SqlConsoleFieldSchema;
  targetField: SqlConsoleFieldSchema;
}

interface QueryScope {
  tables: SqlConsoleTableSchema[];
  tableMap: Map<string, SqlConsoleTableSchema>;
}

interface PreparedQuery {
  table: SqlConsoleTableSchema;
  joins: PreparedJoin[];
  scope: QueryScope;
  select: FieldExpression[];
  from: string;
  where: SqlConsoleWhereCondition[];
  groupBy: SqlConsoleFieldSchema[];
  having: SqlConsoleWhereCondition[];
  orderBy: Array<{
    field: string;
    direction: "asc" | "desc";
    outputKey: string;
  }>;
  limit: number;
  sql: string;
  warnings: string[];
}

interface SqlConsolePublicCatalog {
  publicTables: SqlConsoleTableSchema[];
  internalToPublicTableName: Map<string, string>;
  publicToInternalTableName: Map<string, string>;
  internalToPublicFieldRef: Map<string, string>;
  publicToInternalFieldRef: Map<string, string>;
  internalToPublicOutputKey: Map<string, string>;
}

function createField(
  tableName: string,
  fieldName: string,
  label: string,
  type: SqlConsoleFieldType,
  description: string,
  options?: Partial<Pick<SqlConsoleFieldSchema, "permission" | "allowedIn">>,
): SqlConsoleFieldSchema {
  return {
    tableName,
    fieldName,
    label,
    type,
    description,
    permission: options?.permission ?? "queryable",
    allowedIn: options?.allowedIn ?? ["select", "where", "groupBy", "orderBy"],
  };
}

const sqlConsoleTables: SqlConsoleTableSchema[] = [
  {
    tableName: "analytics_competitions",
    label: "比赛分析视图",
    category: "比赛数据",
    description: "比赛主数据与报名、通知的安全聚合视图。",
    defaultSelect: [
      "analytics_competitions.title",
      "analytics_competitions.category",
      "analytics_competitions.status",
      "analytics_competitions.registration_count",
      "analytics_competitions.pending_count",
    ],
    defaultOrderBy: [{ field: "analytics_competitions.registration_count", direction: "desc" }],
    fields: [
      createField("analytics_competitions", "competition_id", "比赛ID", "string", "匿名化比赛标识。", {
        permission: "masked",
        allowedIn: ["select", "where", "groupBy", "orderBy", "join"],
      }),
      createField("analytics_competitions", "slug", "比赛Slug", "string", "比赛路由标识。"),
      createField("analytics_competitions", "title", "比赛名称", "string", "比赛标题。"),
      createField("analytics_competitions", "category", "比赛分类", "string", "比赛所属分类。"),
      createField("analytics_competitions", "status", "比赛状态", "string", "当前状态。"),
      createField("analytics_competitions", "department", "归属部门", "string", "归口学院或部门。"),
      createField("analytics_competitions", "registration_mode", "报名模式", "string", "个人或团队模式。"),
      createField("analytics_competitions", "registration_start_at", "报名开始", "date", "报名开始时间。"),
      createField("analytics_competitions", "registration_end_at", "报名结束", "date", "报名结束时间。"),
      createField("analytics_competitions", "event_start_at", "比赛开始", "date", "比赛开始时间。"),
      createField("analytics_competitions", "event_end_at", "比赛结束", "date", "比赛结束时间。"),
      createField("analytics_competitions", "registration_count", "报名量", "number", "报名记录数。"),
      createField("analytics_competitions", "approved_count", "通过量", "number", "审核通过报名数。"),
      createField("analytics_competitions", "pending_count", "待审核量", "number", "待审核报名数。"),
      createField("analytics_competitions", "notice_count", "通知量", "number", "关联通知数。"),
      createField("analytics_competitions", "created_at", "创建时间", "date", "比赛创建时间。"),
    ],
  },
  {
    tableName: "analytics_registration_summary",
    label: "报名分析视图",
    category: "报名数据",
    description: "报名记录及安全维度字段，不暴露快照和原始 payload。",
    defaultSelect: [
      "analytics_registration_summary.competition_title",
      "analytics_registration_summary.college",
      "analytics_registration_summary.major",
      "analytics_registration_summary.status",
      "count(*) as total",
    ],
    fields: [
      createField("analytics_registration_summary", "registration_id", "报名ID", "string", "匿名化报名标识。", {
        permission: "masked",
      }),
      createField("analytics_registration_summary", "registration_no", "报名编号", "string", "业务报名编号。"),
      createField("analytics_registration_summary", "competition_id", "比赛ID", "string", "匿名化比赛标识。", {
        permission: "masked",
        allowedIn: ["select", "where", "groupBy", "orderBy", "join"],
      }),
      createField("analytics_registration_summary", "competition_title", "比赛名称", "string", "报名所属比赛。"),
      createField("analytics_registration_summary", "college", "学院", "string", "申请人学院。"),
      createField("analytics_registration_summary", "major", "专业", "string", "申请人专业。"),
      createField("analytics_registration_summary", "grade", "年级", "string", "申请人年级。"),
      createField("analytics_registration_summary", "mode", "报名模式", "string", "个人/团队模式。"),
      createField("analytics_registration_summary", "status", "报名状态", "string", "审核或提交状态。"),
      createField("analytics_registration_summary", "submitted_at", "提交时间", "date", "报名提交时间。"),
    ],
  },
  {
    tableName: "analytics_notice_summary",
    label: "通知分析视图",
    category: "通知数据",
    description: "通知元数据视图，不暴露正文。",
    defaultSelect: [
      "analytics_notice_summary.competition_title",
      "analytics_notice_summary.title",
      "analytics_notice_summary.status",
      "analytics_notice_summary.priority",
      "analytics_notice_summary.published_at",
    ],
    fields: [
      createField("analytics_notice_summary", "notice_id", "通知ID", "string", "匿名化通知标识。", {
        permission: "masked",
      }),
      createField("analytics_notice_summary", "competition_id", "比赛ID", "string", "匿名化比赛标识。", {
        permission: "masked",
        allowedIn: ["select", "where", "groupBy", "orderBy", "join"],
      }),
      createField("analytics_notice_summary", "competition_title", "比赛名称", "string", "通知关联比赛。"),
      createField("analytics_notice_summary", "title", "通知标题", "string", "通知标题。"),
      createField("analytics_notice_summary", "status", "通知状态", "string", "草稿/已发布/已撤回。"),
      createField("analytics_notice_summary", "priority", "优先级", "string", "通知优先级。"),
      createField("analytics_notice_summary", "delivery_scope", "投放范围", "string", "全局或比赛范围。"),
      createField("analytics_notice_summary", "allow_popup", "弹窗投放", "boolean", "是否允许弹窗。"),
      createField("analytics_notice_summary", "published_at", "发布时间", "date", "发布时间。"),
      createField("analytics_notice_summary", "expires_at", "过期时间", "date", "通知过期时间。"),
      createField("analytics_notice_summary", "updated_at", "更新时间", "date", "最近更新时间。"),
    ],
  },
  {
    tableName: "analytics_qa_summary",
    label: "问答分析视图",
    category: "问答数据",
    description: "问答活跃度视图，不暴露正文与作者实名。",
    defaultSelect: [
      "analytics_qa_summary.competition_title",
      "analytics_qa_summary.question_status",
      "analytics_qa_summary.answer_count",
      "analytics_qa_summary.comment_count",
      "analytics_qa_summary.created_at",
    ],
    fields: [
      createField("analytics_qa_summary", "question_id", "问题ID", "string", "匿名化问题标识。", {
        permission: "masked",
      }),
      createField("analytics_qa_summary", "competition_id", "比赛ID", "string", "匿名化比赛标识。", {
        permission: "masked",
        allowedIn: ["select", "where", "groupBy", "orderBy", "join"],
      }),
      createField("analytics_qa_summary", "competition_title", "比赛名称", "string", "问题所属比赛。"),
      createField("analytics_qa_summary", "question_status", "问题状态", "string", "open/closed/hidden。"),
      createField("analytics_qa_summary", "is_pinned", "是否置顶", "boolean", "是否置顶。"),
      createField("analytics_qa_summary", "answer_count", "回答数", "number", "回答总数。"),
      createField("analytics_qa_summary", "accepted_answer_count", "采纳数", "number", "采纳回答数。"),
      createField("analytics_qa_summary", "comment_count", "评论数", "number", "评论总数。"),
      createField("analytics_qa_summary", "created_at", "提问时间", "date", "问题创建时间。"),
      createField("analytics_qa_summary", "last_answer_at", "最后回答时间", "date", "最后一条回答时间。"),
    ],
  },
  {
    tableName: "analytics_content_summary",
    label: "内容运营视图",
    category: "内容数据",
    description: "经验帖、名人堂、获奖证书等内容运营元数据。",
    defaultSelect: [
      "analytics_content_summary.content_type",
      "analytics_content_summary.status",
      "analytics_content_summary.competition_title",
      "analytics_content_summary.award_level",
      "analytics_content_summary.created_at",
    ],
    fields: [
      createField("analytics_content_summary", "content_type", "内容类型", "string", "experience_post / hall_of_fame / award_certificate。"),
      createField("analytics_content_summary", "entry_id", "内容ID", "string", "匿名化内容标识。", {
        permission: "masked",
      }),
      createField("analytics_content_summary", "competition_title", "比赛名称", "string", "内容关联比赛。"),
      createField("analytics_content_summary", "award_level", "获奖等级", "string", "获奖等级或标签。"),
      createField("analytics_content_summary", "status", "状态", "string", "发布、审核或展示状态。"),
      createField("analytics_content_summary", "user_college", "学院", "string", "发布人学院。"),
      createField("analytics_content_summary", "has_review_comment", "含审核备注", "boolean", "是否包含审核说明。"),
      createField("analytics_content_summary", "published_at", "发布时间", "date", "发布时间。"),
      createField("analytics_content_summary", "reviewed_at", "审核时间", "date", "审核时间。"),
      createField("analytics_content_summary", "created_at", "创建时间", "date", "创建时间。"),
    ],
  },
  {
    tableName: "analytics_event_summary",
    label: "行为事件视图",
    category: "访问数据",
    description: "站内埋点事件视图，用户与会话均匿名化。",
    defaultSelect: [
      "analytics_event_summary.event_type",
      "analytics_event_summary.target_type",
      "analytics_event_summary.source_page",
      "analytics_event_summary.created_at",
    ],
    fields: [
      createField("analytics_event_summary", "event_id", "事件ID", "string", "匿名化事件标识。", {
        permission: "masked",
      }),
      createField("analytics_event_summary", "event_type", "事件类型", "string", "埋点事件类型。"),
      createField("analytics_event_summary", "target_type", "目标类型", "string", "埋点目标类型。"),
      createField("analytics_event_summary", "target_id", "目标ID", "string", "匿名化目标标识。", {
        permission: "masked",
      }),
      createField("analytics_event_summary", "source_page", "来源页面", "string", "事件来源页面。"),
      createField("analytics_event_summary", "created_at", "发生时间", "date", "事件发生时间。"),
    ],
  },
  {
    tableName: "ops_error_summary",
    label: "接口错误视图",
    category: "运维数据",
    description: "接口错误与状态码统计视图，仅超级管理员和安全角色开放。",
    defaultSelect: [
      "ops_error_summary.scope",
      "ops_error_summary.method",
      "ops_error_summary.path",
      "ops_error_summary.status_code",
      "ops_error_summary.created_at",
    ],
    fields: [
      createField("ops_error_summary", "error_id", "错误ID", "string", "匿名化错误标识。", {
        permission: "masked",
      }),
      createField("ops_error_summary", "scope", "错误范围", "string", "接口或模块范围。"),
      createField("ops_error_summary", "method", "HTTP方法", "string", "请求方法。"),
      createField("ops_error_summary", "path", "请求路径", "string", "错误接口路径。"),
      createField("ops_error_summary", "status_code", "状态码", "number", "HTTP 状态码。"),
      createField("ops_error_summary", "error_name", "错误类型", "string", "错误分类。"),
      createField("ops_error_summary", "created_at", "发生时间", "date", "错误发生时间。"),
    ],
  },
  {
    tableName: "security_access_summary",
    label: "安全访问视图",
    category: "安全与访问数据",
    description: "访问日志、安全事件与告警的聚合只读视图。",
    defaultSelect: [
      "security_access_summary.source_type",
      "security_access_summary.event_key",
      "security_access_summary.path",
      "security_access_summary.risk_level",
      "security_access_summary.created_at",
    ],
    fields: [
      createField("security_access_summary", "source_type", "来源类型", "string", "access_log / security_event / security_alert。"),
      createField("security_access_summary", "record_id", "记录ID", "string", "匿名化安全记录标识。", {
        permission: "masked",
      }),
      createField("security_access_summary", "event_key", "事件键", "string", "事件或告警类型。"),
      createField("security_access_summary", "risk_level", "风险等级", "string", "风险或严重级别。"),
      createField("security_access_summary", "status", "状态码/状态", "string", "HTTP 状态或告警状态。"),
      createField("security_access_summary", "path", "路径", "string", "访问路径。"),
      createField("security_access_summary", "country", "国家", "string", "来源国家。"),
      createField("security_access_summary", "province", "省份", "string", "来源省份。"),
      createField("security_access_summary", "city", "城市", "string", "来源城市。"),
      createField("security_access_summary", "is_guangdong", "广东来源", "boolean", "是否广东来源。"),
      createField("security_access_summary", "is_whitelisted", "白名单放行", "boolean", "是否命中白名单。"),
      createField("security_access_summary", "is_blocked", "已拦截", "boolean", "是否已拦截。"),
      createField("security_access_summary", "created_at", "发生时间", "date", "记录创建时间。"),
    ],
  },
];

const sqlConsoleTableMap = new Map(
  sqlConsoleTables.map((table) => [table.tableName, table] as const),
);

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

const sqlConsoleRoleTables: Record<UserRole, string[]> = {
  super_admin: sqlConsoleTables.map((item) => item.tableName),
  temporary_admin: sqlConsoleTables.map((item) => item.tableName),
  business_admin: [
    "analytics_competitions",
    "analytics_registration_summary",
    "analytics_notice_summary",
    "analytics_qa_summary",
    "analytics_content_summary",
    "analytics_event_summary",
  ],
  competition_admin: [
    "analytics_competitions",
    "analytics_registration_summary",
    "analytics_notice_summary",
    "analytics_qa_summary",
  ],
  analytics_viewer: [
    "analytics_competitions",
    "analytics_registration_summary",
    "analytics_qa_summary",
    "analytics_content_summary",
    "analytics_event_summary",
  ],
  security_admin: ["ops_error_summary", "security_access_summary"],
  supervisor: [],
  student_user: [],
  content_editor: [
    "analytics_competitions",
    "analytics_registration_summary",
    "analytics_notice_summary",
    "analytics_qa_summary",
    "analytics_content_summary",
    "analytics_event_summary",
  ],
};

const sqlConsoleJoinRelations = [
  {
    leftTable: "analytics_competitions",
    leftField: "competition_id",
    rightTable: "analytics_registration_summary",
    rightField: "competition_id",
  },
  {
    leftTable: "analytics_competitions",
    leftField: "competition_id",
    rightTable: "analytics_notice_summary",
    rightField: "competition_id",
  },
  {
    leftTable: "analytics_competitions",
    leftField: "competition_id",
    rightTable: "analytics_qa_summary",
    rightField: "competition_id",
  },
  {
    leftTable: "analytics_registration_summary",
    leftField: "competition_id",
    rightTable: "analytics_notice_summary",
    rightField: "competition_id",
  },
  {
    leftTable: "analytics_registration_summary",
    leftField: "competition_id",
    rightTable: "analytics_qa_summary",
    rightField: "competition_id",
  },
  {
    leftTable: "analytics_notice_summary",
    leftField: "competition_id",
    rightTable: "analytics_qa_summary",
    rightField: "competition_id",
  },
] as const;

function normalizeDateLike(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "-" || !/\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return null;
  }
  const date = new Date(trimmed.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function extractWindowDates(label: string | undefined) {
  if (!label) {
    return { startAt: null, endAt: null };
  }
  const matches = label.match(/\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?/g) ?? [];
  return {
    startAt: normalizeDateLike(matches[0]),
    endAt: normalizeDateLike(matches[matches.length - 1]),
  };
}

function hashStableKey(input: string) {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

function escapeRegExp(input: string) {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function replaceMappedTokens(
  input: string,
  mapping: Map<string, string>,
  pattern: RegExp,
) {
  return input.replace(pattern, (matched) => mapping.get(matched) ?? matched);
}

function replaceFieldRefsInText(
  input: string,
  mapping: Map<string, string>,
) {
  return replaceMappedTokens(
    input,
    mapping,
    /\b[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*\b/gi,
  );
}

function replaceTableNamesInText(
  input: string,
  mapping: Map<string, string>,
) {
  let output = input;
  const entries = [...mapping.entries()].sort((left, right) => right[0].length - left[0].length);
  for (const [source, target] of entries) {
    output = output.replace(new RegExp(`\\b${escapeRegExp(source)}\\b`, "g"), target);
  }
  return output;
}

function buildSqlConsolePublicCatalog(): SqlConsolePublicCatalog {
  const internalToPublicTableName = new Map<string, string>();
  const publicToInternalTableName = new Map<string, string>();
  const internalToPublicFieldRef = new Map<string, string>();
  const publicToInternalFieldRef = new Map<string, string>();
  const internalToPublicOutputKey = new Map<string, string>();

  for (const table of sqlConsoleTables) {
    const publicTableName = `view_${hashStableKey(table.tableName).slice(0, 8)}`;
    internalToPublicTableName.set(table.tableName, publicTableName);
    publicToInternalTableName.set(publicTableName, table.tableName);

    for (const field of table.fields) {
      const internalRef = `${table.tableName}.${field.fieldName}`;
      const publicFieldName = `col_${hashStableKey(internalRef).slice(0, 10)}`;
      const publicRef = `${publicTableName}.${publicFieldName}`;
      internalToPublicFieldRef.set(internalRef, publicRef);
      publicToInternalFieldRef.set(publicRef, internalRef);
      internalToPublicOutputKey.set(
        `${table.tableName}__${field.fieldName}`,
        `out_${hashStableKey(`${table.tableName}__${field.fieldName}`).slice(0, 12)}`,
      );
    }
  }

  const publicTables = sqlConsoleTables.map<SqlConsoleTableSchema>((table) => {
    const publicTableName = internalToPublicTableName.get(table.tableName) ?? table.tableName;

    return {
      ...table,
      tableName: publicTableName,
      fields: table.fields.map((field) => {
        const publicRef =
          internalToPublicFieldRef.get(`${field.tableName}.${field.fieldName}`) ??
          `${publicTableName}.${field.fieldName}`;
        const [, publicFieldName = field.fieldName] = publicRef.split(".");
        return {
          ...field,
          tableName: publicTableName,
          fieldName: publicFieldName,
        };
      }),
      defaultSelect: table.defaultSelect.map((expression) =>
        replaceFieldRefsInText(expression, internalToPublicFieldRef),
      ),
      defaultOrderBy: table.defaultOrderBy?.map((item) => ({
        ...item,
        field: internalToPublicFieldRef.get(item.field) ?? item.field,
      })),
    };
  });

  return {
    publicTables,
    internalToPublicTableName,
    publicToInternalTableName,
    internalToPublicFieldRef,
    publicToInternalFieldRef,
    internalToPublicOutputKey,
  };
}

const sqlConsolePublicCatalog = buildSqlConsolePublicCatalog();

function toPublicSqlConsoleText(input: string) {
  return replaceTableNamesInText(
    replaceFieldRefsInText(input, sqlConsolePublicCatalog.internalToPublicFieldRef),
    sqlConsolePublicCatalog.internalToPublicTableName,
  );
}

function toInternalSqlConsoleText(input: string) {
  return replaceTableNamesInText(
    replaceFieldRefsInText(input, sqlConsolePublicCatalog.publicToInternalFieldRef),
    sqlConsolePublicCatalog.publicToInternalTableName,
  );
}

function toInternalSqlConsoleQueryDraft(
  queryDraft: SqlConsoleQueryDraft,
): SqlConsoleQueryDraft {
  return {
    ...queryDraft,
    select: queryDraft.select.map((item) => toInternalSqlConsoleText(item)),
    from: queryDraft.from
      ? sqlConsolePublicCatalog.publicToInternalTableName.get(queryDraft.from) ?? queryDraft.from
      : null,
    joins: queryDraft.joins.map((join) => ({
      ...join,
      table: sqlConsolePublicCatalog.publicToInternalTableName.get(join.table) ?? join.table,
      on: toInternalSqlConsoleText(join.on),
    })),
    where: queryDraft.where.map((condition) => ({
      ...condition,
      field: sqlConsolePublicCatalog.publicToInternalFieldRef.get(condition.field) ?? condition.field,
    })),
    groupBy: queryDraft.groupBy.map(
      (field) => sqlConsolePublicCatalog.publicToInternalFieldRef.get(field) ?? field,
    ),
    having: queryDraft.having.map((condition) => ({
      ...condition,
      field: sqlConsolePublicCatalog.publicToInternalFieldRef.get(condition.field) ?? condition.field,
    })),
    orderBy: queryDraft.orderBy.map((item) => ({
      ...item,
      field: sqlConsolePublicCatalog.publicToInternalFieldRef.get(item.field) ?? item.field,
    })),
  };
}

function toPublicSqlConsoleValidationResult(
  result: SqlConsoleValidationResult,
): SqlConsoleValidationResult {
  return {
    ...result,
    sql: toPublicSqlConsoleText(result.sql),
    warnings: result.warnings.map((warning) => toPublicSqlConsoleText(warning)),
    errors: result.errors.map((error) => toPublicSqlConsoleText(error)),
  };
}

function toPublicSqlConsoleQueryResult(
  result: SqlConsoleQueryResult,
): SqlConsoleQueryResult {
  return {
    ...result,
    columns: result.columns.map((column) => ({
      ...column,
      key: sqlConsolePublicCatalog.internalToPublicOutputKey.get(column.key) ?? column.key,
    })),
    rows: result.rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          sqlConsolePublicCatalog.internalToPublicOutputKey.get(key) ?? key,
          value,
        ]),
      ),
    ),
  };
}

function coerceLimit(input: number) {
  if (!Number.isFinite(input) || input <= 0) {
    return DEFAULT_SQL_CONSOLE_LIMIT;
  }
  return Math.min(MAX_SQL_CONSOLE_LIMIT, Math.max(1, Math.trunc(input)));
}

function buildSqlConsoleContext(sessionUser: SessionUser): SqlConsoleContext {
  return {
    sessionUser,
    scopedCompetitionIds: hasGlobalDashboardScope(sessionUser)
      ? null
      : new Set(sessionUser.scopedCompetitionIds),
  };
}

function getRoleTables(sessionUser: SessionUser) {
  const resolved = new Set<string>();
  for (const role of sessionUser.roles.length > 0 ? sessionUser.roles : [sessionUser.role]) {
    const normalizedRole = normalizeUserRole(role);
    for (const tableName of sqlConsoleRoleTables[normalizedRole] ?? []) {
      resolved.add(tableName);
    }
  }
  return [...resolved];
}

function getVisibleTables(sessionUser: SessionUser) {
  const roleTables = new Set(getRoleTables(sessionUser));
  return sqlConsoleTables.filter((table) => roleTables.has(table.tableName));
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
    const registrationWindow = extractWindowDates(competition.registrationWindow);
    const eventWindow = extractWindowDates(competition.eventWindow);

    return {
      competition_id: hashStableKey(competition.id),
      slug: competition.id,
      title: competition.title,
      category: competition.category,
      status: competition.status,
      department: competition.department,
      registration_mode: competition.registrationMode,
      registration_start_at: registrationWindow.startAt,
      registration_end_at: registrationWindow.endAt,
      event_start_at: eventWindow.startAt,
      event_end_at: eventWindow.endAt,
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
  if (!isDatabaseConfigured()) {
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
  if (!isDatabaseConfigured()) {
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
  if (!isDatabaseConfigured()) {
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

function createQueryScope(tables: SqlConsoleTableSchema[]): QueryScope {
  const uniqueTables = [...new Map(tables.map((table) => [table.tableName, table])).values()];
  return {
    tables: uniqueTables,
    tableMap: new Map(uniqueTables.map((table) => [table.tableName, table] as const)),
  };
}

function findField(scope: QueryScope, fieldNameRef: string) {
  const [tableName, fieldName] = fieldNameRef.split(".");
  if (!tableName || !fieldName) {
    return null;
  }
  const table = scope.tableMap.get(tableName);
  if (!table) {
    return null;
  }
  return table.fields.find((field) => field.fieldName === fieldName) ?? null;
}

function fieldRef(field: SqlConsoleFieldSchema) {
  return `${field.tableName}.${field.fieldName}`;
}

function fieldOutputKey(field: SqlConsoleFieldSchema) {
  return `${field.tableName}__${field.fieldName}`;
}

function parseSelectExpression(
  scope: QueryScope,
  rawExpression: string,
): FieldExpression | null {
  const expression = rawExpression.trim();
  const plainField = findField(scope, expression);
  if (plainField) {
    return {
      kind: "field",
      field: plainField,
      key: fieldOutputKey(plainField),
      sql: expression,
      label: plainField.label,
      type: plainField.type,
    };
  }

  const countStarMatch = expression.match(/^count\(\*\)\s+as\s+([a-z_][a-z0-9_]*)$/i);
  if (countStarMatch) {
    return {
      kind: "aggregate",
      aggregate: "count",
      key: countStarMatch[1],
      sql: expression,
      label: countStarMatch[1],
      type: "number",
    };
  }

  const countDistinctMatch = expression.match(
    /^count\(\s*distinct\s+([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\s*\)\s+as\s+([a-z_][a-z0-9_]*)$/i,
  );
  if (countDistinctMatch) {
    const field = findField(scope, countDistinctMatch[1]);
    if (!field) return null;
    return {
      kind: "aggregate",
      aggregate: "count_distinct",
      field,
      key: countDistinctMatch[2],
      sql: expression,
      label: countDistinctMatch[2],
      type: "number",
    };
  }

  const simpleAggregateMatch = expression.match(
    /^(sum|avg|min|max)\(\s*([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\s*\)\s+as\s+([a-z_][a-z0-9_]*)$/i,
  );
  if (simpleAggregateMatch) {
    const field = findField(scope, simpleAggregateMatch[2]);
    if (!field) return null;
    const aggregate = simpleAggregateMatch[1].toLowerCase() as Extract<
      FieldExpression extends { kind: "aggregate"; aggregate: infer T } ? T : never,
      "sum" | "avg" | "min" | "max"
    >;
    return {
      kind: "aggregate",
      aggregate,
      field,
      key: simpleAggregateMatch[3],
      sql: expression,
      label: simpleAggregateMatch[3],
      type: aggregate === "min" || aggregate === "max" ? field.type : "number",
    };
  }

  return null;
}

function quoteValue(value: unknown) {
  if (value == null) {
    return "null";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

function buildConditionSql(conditions: SqlConsoleWhereCondition[]) {
  return conditions
    .map((item, index) => {
      const prefix = index === 0 ? "" : `${item.logic ?? "AND"} `;
      const operator = item.operator.toLowerCase();
      if (operator === "is null" || operator === "is not null") {
        return `${prefix}${item.field} ${item.operator.toUpperCase()}`;
      }
      if (operator === "between") {
        return `${prefix}${item.field} BETWEEN ${quoteValue(item.value)} AND ${quoteValue(item.secondValue)}`;
      }
      if (operator === "in" || operator === "not in") {
        const list = Array.isArray(item.value) ? item.value : [item.value];
        return `${prefix}${item.field} ${item.operator.toUpperCase()} (${list.map((value) => quoteValue(value)).join(", ")})`;
      }
      return `${prefix}${item.field} ${item.operator} ${quoteValue(item.value)}`;
    })
    .join(" ");
}

function getAccessibleTable(sessionUser: SessionUser, tableName: string) {
  const table = sqlConsoleTableMap.get(tableName);
  if (!table) {
    return null;
  }
  const visibleTableNames = new Set(getRoleTables(sessionUser));
  return visibleTableNames.has(tableName) ? table : null;
}

function normalizeJoinClause(join: SqlConsoleJoinClause): SqlConsoleJoinClause {
  return {
    type: join.type === "inner" ? "inner" : "left",
    table: join.table.trim(),
    on: join.on.trim(),
  };
}

function normalizeCondition(condition: SqlConsoleWhereCondition): SqlConsoleWhereCondition {
  return {
    ...condition,
    field: condition.field.trim(),
    logic: condition.logic ?? "AND",
  };
}

function normalizeQueryDraft(query: SqlConsoleQueryDraft): SqlConsoleQueryDraft {
  return {
    select: query.select.map((item) => item.trim()).filter(Boolean),
    from: query.from?.trim() || null,
    joins: (query.joins ?? []).map(normalizeJoinClause).filter((item) => item.table && item.on),
    where: (query.where ?? []).map(normalizeCondition).filter((item) => item.field),
    groupBy: (query.groupBy ?? []).map((item) => item.trim()).filter(Boolean),
    having: (query.having ?? []).map(normalizeCondition).filter((item) => item.field),
    orderBy: (query.orderBy ?? [])
      .map((item) => ({
        field: item.field.trim(),
        direction: (item.direction === "asc" ? "asc" : "desc") as "asc" | "desc",
      }))
      .filter((item) => item.field),
    limit: coerceLimit(query.limit),
  };
}

function buildValidationError(sql: string, errors: string[], warnings: string[]): SqlConsoleValidationResult {
  return {
    valid: false,
    sql,
    warnings,
    errors,
  };
}

function validateConditionValue(condition: SqlConsoleWhereCondition) {
  if (condition.operator === "between" && condition.secondValue === undefined) {
    return `字段 ${condition.field} 的 between 条件缺少第二个值。`;
  }
  if ((condition.operator === "in" || condition.operator === "not in") && !Array.isArray(condition.value)) {
    return `字段 ${condition.field} 的 ${condition.operator} 条件必须提供数组值。`;
  }
  return null;
}

function validateScopedCondition(
  scope: QueryScope,
  condition: SqlConsoleWhereCondition,
  clause: "where" | "groupBy" | "join",
) {
  const field = findField(scope, condition.field);
  if (!field) {
    return `字段 ${condition.field} 不在白名单中。`;
  }
  if (!field.allowedIn.includes(clause)) {
    return `字段 ${condition.field} 不允许用于 ${clause.toUpperCase()}。`;
  }
  return validateConditionValue(condition);
}

function validateHavingCondition(
  condition: SqlConsoleWhereCondition,
  allowedKeys: Set<string>,
) {
  if (!allowedKeys.has(condition.field)) {
    return `字段 ${condition.field} 不允许用于 HAVING。HAVING 仅支持聚合别名或 GROUP BY 字段。`;
  }
  return validateConditionValue(condition);
}

function comparePrimitive(left: PrimitiveValue, right: PrimitiveValue) {
  if (left == null && right == null) return 0;
  if (left == null) return -1;
  if (right == null) return 1;

  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }

  if (typeof left === "boolean" && typeof right === "boolean") {
    return Number(left) - Number(right);
  }

  const leftDate = typeof left === "string" ? Date.parse(left) : Number.NaN;
  const rightDate = typeof right === "string" ? Date.parse(right) : Number.NaN;
  if (!Number.isNaN(leftDate) && !Number.isNaN(rightDate)) {
    return leftDate - rightDate;
  }

  return String(left).localeCompare(String(right), "zh-CN");
}

function valueForDistinct(value: PrimitiveValue) {
  return value == null ? "__NULL__" : String(value);
}

function evaluateCondition(row: Record<string, unknown>, condition: SqlConsoleWhereCondition) {
  const leftValue = (row[condition.field] as PrimitiveValue | undefined) ?? null;
  switch (condition.operator) {
    case "=":
      return leftValue === (condition.value ?? null);
    case "!=":
      return leftValue !== (condition.value ?? null);
    case ">":
      return comparePrimitive(leftValue, (condition.value as PrimitiveValue) ?? null) > 0;
    case ">=":
      return comparePrimitive(leftValue, (condition.value as PrimitiveValue) ?? null) >= 0;
    case "<":
      return comparePrimitive(leftValue, (condition.value as PrimitiveValue) ?? null) < 0;
    case "<=":
      return comparePrimitive(leftValue, (condition.value as PrimitiveValue) ?? null) <= 0;
    case "like":
      return String(leftValue ?? "").toLowerCase().includes(String(condition.value ?? "").toLowerCase());
    case "in":
      return Array.isArray(condition.value) && condition.value.includes(leftValue as never);
    case "not in":
      return Array.isArray(condition.value) && !condition.value.includes(leftValue as never);
    case "between":
      return (
        comparePrimitive(leftValue, (condition.value as PrimitiveValue) ?? null) >= 0 &&
        comparePrimitive(leftValue, (condition.secondValue as PrimitiveValue) ?? null) <= 0
      );
    case "is null":
      return leftValue == null;
    case "is not null":
      return leftValue != null;
    default:
      return false;
  }
}

function applyConditions<T extends Record<string, unknown>>(
  rows: T[],
  conditions: SqlConsoleWhereCondition[],
) {
  if (conditions.length === 0) {
    return rows;
  }

  return rows.filter((row) =>
    conditions.reduce<boolean | null>((matched, condition, index) => {
      const current = evaluateCondition(row, condition);
      if (index === 0 || matched === null) {
        return current;
      }
      return (condition.logic ?? "AND") === "OR" ? matched || current : matched && current;
    }, null) ?? false,
  );
}

function projectExpression(row: DataRow, expression: FieldExpression) {
  if (expression.kind === "field") {
    return row[fieldRef(expression.field)] ?? null;
  }
  return null;
}

function aggregateExpression(rows: DataRow[], expression: FieldExpression) {
  if (expression.kind !== "aggregate") {
    return null;
  }

  if (expression.aggregate === "count") {
    return rows.length;
  }

  const values = expression.field
    ? rows.map((row) => row[fieldRef(expression.field!)] ?? null)
    : [];

  if (expression.aggregate === "count_distinct") {
    return new Set(values.map((item) => valueForDistinct(item))).size;
  }

  const numericValues = values
    .map((item) => (typeof item === "number" ? item : item == null ? null : Number(item)))
    .filter((item): item is number => item != null && Number.isFinite(item));

  if (expression.aggregate === "sum") {
    return numericValues.reduce((sum, value) => sum + value, 0);
  }

  if (expression.aggregate === "avg") {
    if (numericValues.length === 0) return null;
    return Number((numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length).toFixed(2));
  }

  if (expression.aggregate === "min") {
    return values.reduce<PrimitiveValue>((current, value) => {
      if (current == null) return value;
      if (value == null) return current;
      return comparePrimitive(current, value) <= 0 ? current : value;
    }, null);
  }

  if (expression.aggregate === "max") {
    return values.reduce<PrimitiveValue>((current, value) => {
      if (current == null) return value;
      if (value == null) return current;
      return comparePrimitive(current, value) >= 0 ? current : value;
    }, null);
  }

  return null;
}

function isAllowedJoinRelation(leftField: SqlConsoleFieldSchema, rightField: SqlConsoleFieldSchema) {
  return sqlConsoleJoinRelations.some(
    (relation) =>
      (relation.leftTable === leftField.tableName &&
        relation.leftField === leftField.fieldName &&
        relation.rightTable === rightField.tableName &&
        relation.rightField === rightField.fieldName) ||
      (relation.leftTable === rightField.tableName &&
        relation.leftField === rightField.fieldName &&
        relation.rightTable === leftField.tableName &&
        relation.rightField === leftField.fieldName),
  );
}

function parseJoinOnExpression(on: string) {
  const match = on.match(
    /^([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)\s*=\s*([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*)$/i,
  );
  if (!match) {
    return null;
  }
  return {
    left: match[1],
    right: match[2],
  };
}

function prepareJoinClauses(
  sessionUser: SessionUser,
  baseTable: SqlConsoleTableSchema,
  joins: SqlConsoleJoinClause[],
  errors: string[],
) {
  const scopeTables = [baseTable];
  const joinedTableNames = new Set([baseTable.tableName]);
  const preparedJoins: PreparedJoin[] = [];

  for (const join of joins) {
    if (joinedTableNames.has(join.table)) {
      errors.push(`JOIN 表 ${join.table} 重复出现。`);
      continue;
    }

    const joinTable = getAccessibleTable(sessionUser, join.table);
    if (!joinTable) {
      errors.push(`当前角色无权访问 JOIN 表 ${join.table}。`);
      continue;
    }

    const parsedOn = parseJoinOnExpression(join.on);
    if (!parsedOn) {
      errors.push(`JOIN ${join.table} 的 ON 条件仅支持 table.field = table.field 形式。`);
      continue;
    }

    const currentScope = createQueryScope([...scopeTables, joinTable]);
    const leftField = findField(currentScope, parsedOn.left);
    const rightField = findField(currentScope, parsedOn.right);
    if (!leftField || !rightField) {
      errors.push(`JOIN ${join.table} 的 ON 条件引用了未授权字段。`);
      continue;
    }

    const leftIsJoinTable = leftField.tableName === joinTable.tableName;
    const rightIsJoinTable = rightField.tableName === joinTable.tableName;
    if (leftIsJoinTable === rightIsJoinTable) {
      errors.push(`JOIN ${join.table} 的 ON 条件必须一侧来自已选表，另一侧来自 JOIN 表。`);
      continue;
    }

    const sourceField = leftIsJoinTable ? rightField : leftField;
    const targetField = leftIsJoinTable ? leftField : rightField;
    if (!sourceField.allowedIn.includes("join") || !targetField.allowedIn.includes("join")) {
      errors.push(`JOIN ${join.table} 的关联字段未开放 JOIN 能力。`);
      continue;
    }

    if (!isAllowedJoinRelation(sourceField, targetField)) {
      errors.push(
        `JOIN ${join.table} 仅允许白名单关联，当前不支持 ${fieldRef(sourceField)} = ${fieldRef(targetField)}。`,
      );
      continue;
    }

    preparedJoins.push({
      type: join.type,
      table: joinTable,
      on: `${fieldRef(sourceField)} = ${fieldRef(targetField)}`,
      sourceField,
      targetField,
    });
    scopeTables.push(joinTable);
    joinedTableNames.add(joinTable.tableName);
  }

  return {
    joins: preparedJoins,
    scope: createQueryScope(scopeTables),
  };
}

function buildSqlFromPreparedQuery(query: PreparedQuery) {
  const joinSql = query.joins
    .map((join) => `${join.type.toUpperCase()} JOIN ${join.table.tableName} ON ${join.on}`)
    .join("\n");
  const whereSql = buildConditionSql(query.where);
  const groupBySql = query.groupBy.map((field) => fieldRef(field)).join(", ");
  const havingSql = buildConditionSql(query.having);
  const orderBySql = query.orderBy
    .map((item) => `${item.field} ${item.direction.toUpperCase()}`)
    .join(", ");

  return [
    `SELECT ${query.select.map((item) => item.sql).join(", ")}`,
    `FROM ${query.from}`,
    joinSql,
    whereSql ? `WHERE ${whereSql}` : "",
    groupBySql ? `GROUP BY ${groupBySql}` : "",
    havingSql ? `HAVING ${havingSql}` : "",
    orderBySql ? `ORDER BY ${orderBySql}` : "",
    `LIMIT ${query.limit}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function prepareSqlConsoleQuery(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): PreparedQuery | SqlConsoleValidationResult {
  const query = normalizeQueryDraft(queryDraft);
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!query.from) {
    return buildValidationError("", ["请选择 FROM 表。"], []);
  }

  const table = getAccessibleTable(sessionUser, query.from);
  if (!table) {
    return buildValidationError("", [`当前角色无权访问 ${query.from}。`], []);
  }

  const joinResult = prepareJoinClauses(sessionUser, table, query.joins, errors);
  const scope = joinResult.scope;

  const selectTokens =
    query.select.length > 0
      ? query.select
      : query.groupBy.length > 0
        ? query.groupBy
        : table.defaultSelect;

  const parsedSelect = selectTokens
    .map((token) => parseSelectExpression(scope, token))
    .filter((item): item is FieldExpression => Boolean(item));

  if (parsedSelect.length !== selectTokens.length) {
    errors.push("SELECT 中存在不受支持的表达式，仅允许白名单字段和 count/sum/avg/min/max 聚合。");
  }

  for (const expression of parsedSelect) {
    if (expression.kind === "field" && !expression.field.allowedIn.includes("select")) {
      errors.push(`字段 ${fieldRef(expression.field)} 不允许用于 SELECT。`);
    }
  }

  const groupByFields = query.groupBy
    .map((token) => findField(scope, token))
    .filter((item): item is SqlConsoleFieldSchema => Boolean(item));

  if (groupByFields.length !== query.groupBy.length) {
    errors.push("GROUP BY 中存在不受支持的字段。");
  }

  for (const field of groupByFields) {
    if (!field.allowedIn.includes("groupBy")) {
      errors.push(`字段 ${fieldRef(field)} 不允许用于 GROUP BY。`);
    }
  }

  const hasAggregate = parsedSelect.some((item) => item.kind === "aggregate");
  if (hasAggregate && query.groupBy.length > 0) {
    const groupSet = new Set(query.groupBy);
    for (const expression of parsedSelect) {
      if (expression.kind === "field" && !groupSet.has(fieldRef(expression.field))) {
        errors.push(`字段 ${fieldRef(expression.field)} 作为明细列时必须同时出现在 GROUP BY 中。`);
      }
    }
  }

  for (const condition of query.where) {
    const error = validateScopedCondition(scope, condition, "where");
    if (error) {
      errors.push(error);
    }
  }

  const outputKeyMap = new Map<string, string>();
  for (const expression of parsedSelect) {
    outputKeyMap.set(expression.key, expression.key);
    if (expression.kind === "field") {
      outputKeyMap.set(fieldRef(expression.field), expression.key);
    }
  }

  const havingAllowedKeys = new Set<string>();
  for (const field of groupByFields) {
    havingAllowedKeys.add(fieldRef(field));
  }
  for (const expression of parsedSelect) {
    if (expression.kind === "aggregate") {
      havingAllowedKeys.add(expression.key);
    }
  }

  if (query.having.length > 0 && !hasAggregate && groupByFields.length === 0) {
    errors.push("HAVING 只能用于聚合查询或 GROUP BY 查询。");
  }
  for (const condition of query.having) {
    const error = validateHavingCondition(condition, havingAllowedKeys);
    if (error) {
      errors.push(error);
    }
  }

  const normalizedOrderBy = query.orderBy
    .map((item) => {
      const outputKey =
        outputKeyMap.get(item.field) ??
        (query.groupBy.includes(item.field) ? item.field : null);
      if (!outputKey) {
        errors.push(`ORDER BY 字段 ${item.field} 不在结果列或 GROUP BY 范围内。`);
        return null;
      }
      return {
        field: item.field,
        direction: item.direction,
        outputKey,
      };
    })
    .filter(
      (
        item,
      ): item is {
        field: string;
        direction: "asc" | "desc";
        outputKey: string;
      } => Boolean(item),
    );

  if (query.limit > MAX_SQL_CONSOLE_LIMIT) {
    warnings.push(`LIMIT 已被收敛到 ${MAX_SQL_CONSOLE_LIMIT}。`);
  }
  if (query.select.length === 0) {
    warnings.push("SELECT 为空，系统已填充当前视图的默认安全字段。");
  }

  const preparedQuery: PreparedQuery = {
    table,
    joins: joinResult.joins,
    scope,
    select: parsedSelect,
    from: table.tableName,
    where: query.where,
    groupBy: groupByFields,
    having: query.having,
    orderBy: normalizedOrderBy,
    limit: query.limit,
    sql: "",
    warnings,
  };
  preparedQuery.sql = buildSqlFromPreparedQuery(preparedQuery);

  if (errors.length > 0) {
    return buildValidationError(preparedQuery.sql, errors, warnings);
  }

  return preparedQuery;
}

function sortRows<T extends Record<string, unknown>>(
  rows: T[],
  orderBy: PreparedQuery["orderBy"],
) {
  if (orderBy.length === 0) {
    return rows;
  }

  return [...rows].sort((left, right) => {
    for (const item of orderBy) {
      const result = comparePrimitive(
        (left[item.outputKey] as PrimitiveValue) ?? null,
        (right[item.outputKey] as PrimitiveValue) ?? null,
      );
      if (result !== 0) {
        return item.direction === "desc" ? -result : result;
      }
    }
    return 0;
  });
}

function pickVisibleRow(row: Record<string, unknown>, select: FieldExpression[]) {
  const result: Record<string, unknown> = {};
  for (const expression of select) {
    result[expression.key] = row[expression.key] ?? null;
  }
  return result;
}

function projectRows(rows: DataRow[], preparedQuery: PreparedQuery) {
  const hasAggregate = preparedQuery.select.some((item) => item.kind === "aggregate");
  const groupKeys = preparedQuery.groupBy.map((item) => fieldRef(item));

  if (hasAggregate || groupKeys.length > 0) {
    const groups = new Map<string, DataRow[]>();
    for (const row of rows) {
      const key =
        groupKeys.length === 0
          ? "__all__"
          : JSON.stringify(groupKeys.map((groupKey) => row[groupKey] ?? null));
      const bucket = groups.get(key) ?? [];
      bucket.push(row);
      groups.set(key, bucket);
    }

    const groupedRows = [...groups.values()].map<Record<string, unknown>>((groupRows) => {
      const result: Record<string, unknown> = {};
      for (const field of preparedQuery.groupBy) {
        result[fieldRef(field)] = groupRows[0]?.[fieldRef(field)] ?? null;
      }
      for (const expression of preparedQuery.select) {
        result[expression.key] =
          expression.kind === "field"
            ? projectExpression(groupRows[0] ?? {}, expression)
            : aggregateExpression(groupRows, expression);
      }
      return result;
    });

    const filteredRows = applyConditions(groupedRows, preparedQuery.having);
    const sortedRows = sortRows(filteredRows, preparedQuery.orderBy);
    return sortedRows.map((row) => pickVisibleRow(row, preparedQuery.select));
  }

  const projected = rows.map<Record<string, unknown>>((row) => {
    const result: Record<string, unknown> = {};
    for (const expression of preparedQuery.select) {
      result[expression.key] = projectExpression(row, expression);
    }
    return result;
  });

  return sortRows(projected, preparedQuery.orderBy);
}

function qualifyRow(tableName: string, row: DataRow) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [`${tableName}.${key}`, value]),
  ) as DataRow;
}

async function loadQualifiedTableRows(
  tableName: string,
  context: SqlConsoleContext,
) {
  const loader = sqlConsoleLoaders[tableName];
  if (!loader) {
    throw new Error(`未找到 ${tableName} 的安全数据加载器。`);
  }
  const rows = await loader(context);
  return rows.map((row) => qualifyRow(tableName, row));
}

function applyJoin(rows: DataRow[], joinRows: DataRow[], join: PreparedJoin) {
  const joinIndex = new Map<string, DataRow[]>();
  for (const row of joinRows) {
    const key = valueForDistinct(row[fieldRef(join.targetField)] ?? null);
    const bucket = joinIndex.get(key) ?? [];
    bucket.push(row);
    joinIndex.set(key, bucket);
  }

  const nextRows: DataRow[] = [];
  for (const row of rows) {
    const key = valueForDistinct(row[fieldRef(join.sourceField)] ?? null);
    const matches = joinIndex.get(key) ?? [];
    if (matches.length === 0) {
      if (join.type === "left") {
        nextRows.push(row);
      }
      continue;
    }
    for (const match of matches) {
      nextRows.push({
        ...row,
        ...match,
      });
    }
  }

  return nextRows;
}

export async function getSqlConsoleSchema(sessionUser: SessionUser): Promise<SqlConsoleSchemaPayload> {
  const visibleInternalTableNames = new Set(
    getVisibleTables(sessionUser).map((item) => item.tableName),
  );
  const tables = sqlConsolePublicCatalog.publicTables.filter((table) => {
    const internalTableName =
      sqlConsolePublicCatalog.publicToInternalTableName.get(table.tableName) ??
      table.tableName;
    return visibleInternalTableNames.has(internalTableName);
  });
  return {
    tables,
    roleTables: tables.map((item) => item.tableName),
    maxLimit: MAX_SQL_CONSOLE_LIMIT,
  };
}

export async function validateSqlConsoleQuery(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): Promise<SqlConsoleValidationResult> {
  const prepared = prepareSqlConsoleQuery(
    sessionUser,
    queryDraft,
  );
  if ("valid" in prepared) {
    return toPublicSqlConsoleValidationResult(prepared);
  }

  return toPublicSqlConsoleValidationResult({
    valid: true,
    sql: prepared.sql,
    warnings: prepared.warnings,
    errors: [],
  });
}

async function runSqlConsoleQueryInternal(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): Promise<SqlConsoleQueryResult> {
  const prepared = prepareSqlConsoleQuery(
    sessionUser,
    toInternalSqlConsoleQueryDraft(queryDraft),
  );
  if ("valid" in prepared) {
    throw new Error(prepared.errors[0] ?? "查询不合法。");
  }

  const startedAt = Date.now();
  const context = buildSqlConsoleContext(sessionUser);
  let rows = await loadQualifiedTableRows(prepared.table.tableName, context);

  for (const join of prepared.joins) {
    const joinRows = await loadQualifiedTableRows(join.table.tableName, context);
    rows = applyJoin(rows, joinRows, join);
  }

  const filteredRows = applyConditions(rows, prepared.where);
  const projectedRows = projectRows(filteredRows, prepared);
  const limitedRows = projectedRows.slice(0, prepared.limit);
  const truncated = projectedRows.length > prepared.limit;

  return {
    columns: prepared.select.map((item) => ({
      key: item.key,
      label: item.label,
      type: item.type,
    })),
    rows: limitedRows,
    rowCount: projectedRows.length,
    elapsedMs: Date.now() - startedAt,
    truncated,
  };
}

export async function runSqlConsoleQuery(
  sessionUser: SessionUser,
  queryDraft: SqlConsoleQueryDraft,
): Promise<SqlConsoleQueryResult> {
  const internalDraft = toInternalSqlConsoleQueryDraft(queryDraft);
  const validation = prepareSqlConsoleQuery(sessionUser, internalDraft);
  if ("valid" in validation) {
    const publicValidation = toPublicSqlConsoleValidationResult(validation);
    throw new Error(publicValidation.errors[0] ?? "查询不合法。");
  }

  const result = await runSqlConsoleQueryInternal(sessionUser, internalDraft);
  return toPublicSqlConsoleQueryResult(result);
}

export { DEFAULT_SQL_CONSOLE_LIMIT, MAX_SQL_CONSOLE_LIMIT };
