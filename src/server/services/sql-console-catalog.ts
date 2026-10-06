import type { SqlConsoleTableSchema, SqlConsoleFieldType, SqlConsoleFieldSchema, SqlConsoleQueryDraft, SqlConsoleValidationResult, SqlConsoleQueryResult } from "@/lib/admin/sql-console-types";
import type { UserRole } from "@/lib/types";
import { createHash } from "node:crypto";
import type { SessionUser } from "@/lib/auth/session";
import { normalizeUserRole } from "@/lib/auth/role-utils";

export const MAX_SQL_CONSOLE_LIMIT = 1000;

export const DEFAULT_SQL_CONSOLE_LIMIT = 100;

export type PrimitiveValue = string | number | boolean | null;

export type DataRow = Record<string, PrimitiveValue>;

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

export const sqlConsoleTableMap = new Map(
  sqlConsoleTables.map((table) => [table.tableName, table] as const),
);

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
  club_admin: [],
  content_editor: [
    "analytics_competitions",
    "analytics_registration_summary",
    "analytics_notice_summary",
    "analytics_qa_summary",
    "analytics_content_summary",
    "analytics_event_summary",
  ],
};

export const sqlConsoleJoinRelations = [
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

export function hashStableKey(input: string) {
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

export const sqlConsolePublicCatalog = buildSqlConsolePublicCatalog();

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

export function toInternalSqlConsoleQueryDraft(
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

export function toPublicSqlConsoleValidationResult(
  result: SqlConsoleValidationResult,
): SqlConsoleValidationResult {
  return {
    ...result,
    sql: toPublicSqlConsoleText(result.sql),
    warnings: result.warnings.map((warning) => toPublicSqlConsoleText(warning)),
    errors: result.errors.map((error) => toPublicSqlConsoleText(error)),
  };
}

export function toPublicSqlConsoleQueryResult(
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

export function getRoleTables(sessionUser: SessionUser) {
  const resolved = new Set<string>();
  for (const role of sessionUser.roles.length > 0 ? sessionUser.roles : [sessionUser.role]) {
    const normalizedRole = normalizeUserRole(role);
    for (const tableName of sqlConsoleRoleTables[normalizedRole] ?? []) {
      resolved.add(tableName);
    }
  }
  return [...resolved];
}

export function getVisibleTables(sessionUser: SessionUser) {
  const roleTables = new Set(getRoleTables(sessionUser));
  return sqlConsoleTables.filter((table) => roleTables.has(table.tableName));
}

