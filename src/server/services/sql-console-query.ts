import type { SqlConsoleFieldSchema, SqlConsoleFieldType, SqlConsoleTableSchema, SqlConsoleWhereCondition, SqlConsoleJoinClause, SqlConsoleQueryDraft, SqlConsoleValidationResult } from "@/lib/admin/sql-console-types";
import { DEFAULT_SQL_CONSOLE_LIMIT, MAX_SQL_CONSOLE_LIMIT, sqlConsoleTableMap, getRoleTables, sqlConsoleJoinRelations } from "./sql-console-catalog";
import type { SessionUser } from "@/lib/auth/session";
import type { PrimitiveValue, DataRow } from "./sql-console-catalog";

// These are synchronous evaluation budgets, not a database timeout or an SLA.
export const MAX_SQL_CONSOLE_INTERMEDIATE_ROWS = 20_000;
export const MAX_SQL_CONSOLE_WORK = 5_000_000;

export function assertSqlConsoleRowBudget(rowCount: number) {
  if (rowCount > MAX_SQL_CONSOLE_INTERMEDIATE_ROWS) {
    throw new Error("查询中间结果超过安全行数预算，请缩小查询范围。");
  }
}

export function consumeSqlConsoleWork(budget: { remainingWork: number }, work: number) {
  budget.remainingWork -= work;
  if (budget.remainingWork < 0) {
    throw new Error("查询计算量超过安全预算，请减少条件或关联范围。");
  }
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

export interface PreparedQuery {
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

function coerceLimit(input: number) {
  if (!Number.isFinite(input) || input <= 0) {
    return DEFAULT_SQL_CONSOLE_LIMIT;
  }
  return Math.min(MAX_SQL_CONSOLE_LIMIT, Math.max(1, Math.trunc(input)));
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

export function applyConditions<T extends Record<string, unknown>>(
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

export function prepareSqlConsoleQuery(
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

export function projectRows(rows: DataRow[], preparedQuery: PreparedQuery) {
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

export function applyJoin(rows: DataRow[], joinRows: DataRow[], join: PreparedJoin, budget: { remainingWork: number }) {
  assertSqlConsoleRowBudget(rows.length);
  assertSqlConsoleRowBudget(joinRows.length);
  consumeSqlConsoleWork(budget, rows.length + joinRows.length);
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
        assertSqlConsoleRowBudget(nextRows.length + 1);
        consumeSqlConsoleWork(budget, 1);
        nextRows.push(row);
      }
      continue;
    }
    for (const match of matches) {
      assertSqlConsoleRowBudget(nextRows.length + 1);
      consumeSqlConsoleWork(budget, Object.keys(row).length + Object.keys(match).length);
      nextRows.push({
        ...row,
        ...match,
      });
    }
  }

  return nextRows;
}

