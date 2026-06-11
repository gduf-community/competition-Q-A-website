"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, Download, FileSpreadsheet, Loader2, Play, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";

import type {
  SqlConsoleFieldSchema,
  SqlConsoleQueryDraft,
  SqlConsoleQueryResult,
  SqlConsoleSchemaPayload,
  SqlConsoleTableSchema,
  SqlConsoleValidationResult,
  SqlConsoleWhereCondition,
} from "@/lib/admin/sql-console-types";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const initialQueryDraft: SqlConsoleQueryDraft = {
  select: [],
  from: null,
  joins: [],
  where: [],
  groupBy: [],
  having: [],
  orderBy: [],
  limit: 100,
};

const operatorOptions: Array<SqlConsoleWhereCondition["operator"]> = [
  "=",
  "!=",
  ">",
  ">=",
  "<",
  "<=",
  "like",
  "in",
  "not in",
  "between",
  "is null",
  "is not null",
];

const permissionLabelMap: Record<SqlConsoleFieldSchema["permission"], string> = {
  queryable: "可查询",
  masked: "脱敏",
  aggregate_only: "仅聚合",
  join_only: "仅关联",
  restricted: "受限",
  forbidden: "禁止",
};

const permissionClassMap: Record<SqlConsoleFieldSchema["permission"], string> = {
  queryable: "border-emerald-200 bg-emerald-50 text-emerald-700",
  masked: "border-sky-200 bg-sky-50 text-sky-700",
  aggregate_only: "border-amber-200 bg-amber-50 text-amber-700",
  join_only: "border-slate-200 bg-slate-50 text-slate-700",
  restricted: "border-zinc-200 bg-zinc-50 text-zinc-700",
  forbidden: "border-rose-200 bg-rose-50 text-rose-700",
};

function makeFieldRef(field: SqlConsoleFieldSchema) {
  return `${field.tableName}.${field.fieldName}`;
}

function buildLocalSqlPreview(query: SqlConsoleQueryDraft) {
  const whereSql = query.where
    .map((item, index) => {
      const prefix = index === 0 ? "" : `${item.logic ?? "AND"} `;
      if (item.operator === "is null" || item.operator === "is not null") {
        return `${prefix}${item.field} ${item.operator.toUpperCase()}`;
      }
      if (item.operator === "between") {
        return `${prefix}${item.field} BETWEEN '${item.value ?? ""}' AND '${item.secondValue ?? ""}'`;
      }
      if (item.operator === "in" || item.operator === "not in") {
        const values = Array.isArray(item.value) ? item.value : String(item.value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
        return `${prefix}${item.field} ${item.operator.toUpperCase()} (${values.map((value) => `'${value}'`).join(", ")})`;
      }
      return `${prefix}${item.field} ${item.operator} '${item.value ?? ""}'`;
    })
    .join(" ");

  const orderSql = query.orderBy
    .map((item) => `${item.field} ${item.direction.toUpperCase()}`)
    .join(", ");

  return [
    `SELECT ${query.select.length > 0 ? query.select.join(", ") : "-- 自动使用默认安全字段 --"}`,
    `FROM ${query.from ?? "-- 请选择视图 --"}`,
    whereSql ? `WHERE ${whereSql}` : "",
    query.groupBy.length > 0 ? `GROUP BY ${query.groupBy.join(", ")}` : "",
    orderSql ? `ORDER BY ${orderSql}` : "",
    `LIMIT ${query.limit || 100}`,
  ]
    .filter(Boolean)
    .join("\n");
}

function inferCellText(value: unknown) {
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

function parseValueFromText(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (!Number.isNaN(Number(trimmed)) && trimmed !== "") return Number(trimmed);
  return trimmed;
}

function downloadBlob(content: BlobPart, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function AnalyticsSqlConsoleView() {
  const [schemaPayload, setSchemaPayload] = useState<SqlConsoleSchemaPayload | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(true);
  const [schemaSearch, setSchemaSearch] = useState("");
  const [selectedTableName, setSelectedTableName] = useState<string | null>(null);
  const [queryDraft, setQueryDraft] = useState<SqlConsoleQueryDraft>(initialQueryDraft);
  const [aggregateInput, setAggregateInput] = useState("count(*) as total");
  const [validation, setValidation] = useState<SqlConsoleValidationResult | null>(null);
  const [queryResult, setQueryResult] = useState<SqlConsoleQueryResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [running, setRunning] = useState(false);
  const [columnVisibility, setColumnVisibility] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let cancelled = false;

    const loadSchema = async () => {
      try {
        const response = await fetch("/api/admin/analytics/schema", {
          cache: "no-store",
        });
        const payload = (await response.json()) as SqlConsoleSchemaPayload & {
          message?: string;
        };
        if (!response.ok) {
          throw new Error(payload.message ?? "加载 SQL 查询台白名单失败");
        }
        if (cancelled) return;

        setSchemaPayload(payload);
        const firstTable = payload.tables[0]?.tableName ?? null;
        setSelectedTableName(firstTable);
        setQueryDraft((current) => ({
          ...current,
          from: current.from ?? firstTable,
        }));
      } catch (error) {
        if (!cancelled) {
          toast.error(error instanceof Error ? error.message : "加载 SQL 查询台白名单失败");
        }
      } finally {
        if (!cancelled) {
          setSchemaLoading(false);
        }
      }
    };

    void loadSchema();
    return () => {
      cancelled = true;
    };
  }, []);

  const tables = useMemo(() => schemaPayload?.tables ?? [], [schemaPayload]);

  const filteredTables = useMemo(() => {
    const keyword = schemaSearch.trim().toLowerCase();
    if (!keyword) {
      return tables;
    }
    return tables.filter((table) => {
      const tableHit =
        table.tableName.toLowerCase().includes(keyword) ||
        table.label.toLowerCase().includes(keyword) ||
        table.category.toLowerCase().includes(keyword) ||
        table.description.toLowerCase().includes(keyword);
      if (tableHit) return true;
      return table.fields.some((field) =>
        `${field.fieldName} ${field.label} ${field.description ?? ""}`
          .toLowerCase()
          .includes(keyword),
      );
    });
  }, [schemaSearch, tables]);

  const groupedTables = useMemo(() => {
    const map = new Map<string, SqlConsoleTableSchema[]>();
    for (const table of filteredTables) {
      const bucket = map.get(table.category) ?? [];
      bucket.push(table);
      map.set(table.category, bucket);
    }
    return [...map.entries()];
  }, [filteredTables]);

  const currentTable =
    tables.find((table) => table.tableName === selectedTableName) ??
    tables.find((table) => table.tableName === queryDraft.from) ??
    null;

  const currentTableFields = currentTable?.fields ?? [];
  const previewSql = validation?.sql ?? buildLocalSqlPreview(queryDraft);
  const visibleColumns = queryResult?.columns.filter((column) => columnVisibility[column.key] !== false) ?? [];

  const updateQueryDraft = (updater: (draft: SqlConsoleQueryDraft) => SqlConsoleQueryDraft) => {
    setQueryDraft((current) => {
      const next = updater(current);
      return next;
    });
    setValidation(null);
  };

  const handleSwitchTable = (tableName: string) => {
    setSelectedTableName(tableName);
    updateQueryDraft(() => ({
      ...initialQueryDraft,
      from: tableName,
      limit: schemaPayload?.maxLimit ? Math.min(100, schemaPayload.maxLimit) : 100,
    }));
    setQueryResult(null);
  };

  const addSelectExpression = (expression: string) => {
    updateQueryDraft((current) => ({
      ...current,
      select: current.select.includes(expression) ? current.select : [...current.select, expression],
    }));
  };

  const addFieldCondition = (field: SqlConsoleFieldSchema) => {
    const fieldRef = makeFieldRef(field);
    updateQueryDraft((current) => ({
      ...current,
      where: [
        ...current.where,
        {
          field: fieldRef,
          operator: field.type === "date" ? ">=" : "=",
          value: field.type === "boolean" ? true : "",
          logic: current.where.length === 0 ? "AND" : "AND",
        },
      ],
    }));
  };

  const addGroupByField = (field: SqlConsoleFieldSchema) => {
    const fieldRef = makeFieldRef(field);
    updateQueryDraft((current) => ({
      ...current,
      groupBy: current.groupBy.includes(fieldRef) ? current.groupBy : [...current.groupBy, fieldRef],
    }));
  };

  const addOrderByField = (field: SqlConsoleFieldSchema) => {
    const fieldRef = makeFieldRef(field);
    updateQueryDraft((current) => ({
      ...current,
      orderBy: current.orderBy.some((item) => item.field === fieldRef)
        ? current.orderBy
        : [...current.orderBy, { field: fieldRef, direction: "desc" }],
    }));
  };

  const runValidation = async () => {
    setValidating(true);
    try {
      const response = await fetch("/api/admin/analytics/sql/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(queryDraft),
      });
      const payload = (await response.json()) as SqlConsoleValidationResult & {
        message?: string;
      };
      setValidation(payload);
      if (!response.ok) {
        const message = payload.errors?.[0] ?? payload.message ?? "SQL 校验失败";
        toast.error(message);
        return;
      }
      toast.success("SQL 校验通过");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "SQL 校验失败");
    } finally {
      setValidating(false);
    }
  };

  const runQuery = async () => {
    setRunning(true);
    try {
      const response = await fetch("/api/admin/analytics/sql/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(queryDraft),
      });
      const payload = (await response.json()) as SqlConsoleQueryResult & {
        message?: string;
      };
      if (!response.ok) {
        throw new Error(payload.message ?? "SQL 查询执行失败");
      }
      setQueryResult(payload);
      setColumnVisibility((current) => {
        const next = { ...current };
        for (const column of payload.columns) {
          if (!(column.key in next)) {
            next[column.key] = true;
          }
        }
        return next;
      });
      toast.success(`查询完成，返回 ${payload.rowCount} 行`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "SQL 查询执行失败");
    } finally {
      setRunning(false);
    }
  };

  const resetQuery = () => {
    setQueryDraft({
      ...initialQueryDraft,
      from: currentTable?.tableName ?? null,
    });
    setValidation(null);
    setQueryResult(null);
  };

  const copySql = async () => {
    await navigator.clipboard.writeText(previewSql);
    toast.success("SQL 已复制");
  };

  const copyResult = async () => {
    if (!queryResult) return;
    const keys = visibleColumns.map((column) => column.key);
    const header = visibleColumns.map((column) => column.label).join("\t");
    const body = queryResult.rows
      .map((row) => keys.map((key) => inferCellText(row[key])).join("\t"))
      .join("\n");
    await navigator.clipboard.writeText([header, body].filter(Boolean).join("\n"));
    toast.success("结果已复制");
  };

  const exportCsv = () => {
    if (!queryResult) return;
    const keys = visibleColumns.map((column) => column.key);
    const header = visibleColumns.map((column) => column.label);
    const lines = [
      header.join(","),
      ...queryResult.rows.map((row) =>
        keys
          .map((key) => `"${inferCellText(row[key]).replace(/"/g, '""')}"`)
          .join(","),
      ),
    ];
    downloadBlob(lines.join("\n"), "analytics-sql-result.csv", "text/csv;charset=utf-8");
  };

  const exportXlsx = async () => {
    if (!queryResult) return;
    const XLSX = await import("xlsx");
    const rows = queryResult.rows.map((row) => {
      const next: Record<string, unknown> = {};
      for (const column of visibleColumns) {
        next[column.label] = row[column.key];
      }
      return next;
    });
    const sheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "QueryResult");
    const buffer = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
    downloadBlob(buffer, "analytics-sql-result.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  };

  if (schemaLoading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          正在加载 SQL 查询台白名单...
        </CardContent>
      </Card>
    );
  }

  if (!schemaPayload || tables.length === 0) {
    return (
      <Card className="border-border/60">
        <CardHeader>
          <CardTitle>SQL 查询台未开放</CardTitle>
          <CardDescription>
            当前角色未分配可查询视图。根据项目约束，督导和学生用户默认不分配查询表。
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <Card className="border-border/60 bg-sky-50/60">
        <CardHeader>
          <CardTitle>安全规则</CardTitle>
          <CardDescription>当前版本使用白名单虚拟表和结构化条件，不直接执行用户手写原生 SQL。</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm text-slate-600 md:grid-cols-2">
          <div>仅支持 `SELECT` 查询，不支持 `INSERT / UPDATE / DELETE / DROP / ALTER`。</div>
          <div>仅允许访问当前角色分配到的白名单视图和字段。</div>
          <div>结果默认限制 100 行，最大 1000 行。</div>
          <div>JOIN / HAVING 暂未开放，避免越权和复杂注入面。</div>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>Schema Explorer</CardTitle>
            <CardDescription>搜索可查询视图和字段，并一键加入结构化查询。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="relative">
              <Search className="absolute left-3 top-3 size-4 text-muted-foreground" />
              <Input
                value={schemaSearch}
                onChange={(event) => setSchemaSearch(event.target.value)}
                placeholder="搜索表名 / 字段名 / 中文含义"
                className="pl-9"
              />
            </div>

            <ScrollArea className="h-[360px] rounded-lg border border-border/60">
              <div className="space-y-4 p-3">
                {groupedTables.map(([category, categoryTables]) => (
                  <div key={category} className="space-y-2">
                    <div className="text-xs font-medium tracking-[0.16em] text-muted-foreground uppercase">
                      {category}
                    </div>
                    {categoryTables.map((table) => (
                      <button
                        key={table.tableName}
                        type="button"
                        onClick={() => handleSwitchTable(table.tableName)}
                        className={`w-full rounded-lg border px-3 py-3 text-left transition ${
                          currentTable?.tableName === table.tableName
                            ? "border-primary bg-primary/5"
                            : "border-border/60 hover:bg-muted/40"
                        }`}
                      >
                        <div className="font-medium">{table.label}</div>
                        <div className="mt-1 text-xs text-muted-foreground">{table.tableName}</div>
                        <div className="mt-2 text-xs text-muted-foreground">{table.description}</div>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </ScrollArea>

            {currentTable ? (
              <div className="space-y-3">
                <div>
                  <div className="font-medium">{currentTable.label}</div>
                  <div className="text-xs text-muted-foreground">{currentTable.description}</div>
                </div>
                <ScrollArea className="h-[420px] rounded-lg border border-border/60">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>字段</TableHead>
                        <TableHead>权限</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {currentTableFields.map((field) => (
                        <TableRow key={makeFieldRef(field)}>
                          <TableCell className="align-top">
                            <div className="font-medium">{field.label}</div>
                            <div className="text-xs text-muted-foreground">{field.fieldName}</div>
                            <div className="mt-1 text-xs text-muted-foreground">{field.description}</div>
                          </TableCell>
                          <TableCell className="align-top">
                            <Badge variant="outline" className={permissionClassMap[field.permission]}>
                              {permissionLabelMap[field.permission]}
                            </Badge>
                          </TableCell>
                          <TableCell className="align-top">
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button size="sm" variant="outline" onClick={() => addSelectExpression(makeFieldRef(field))}>
                                + SELECT
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => addFieldCondition(field)}>
                                + WHERE
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => addGroupByField(field)}>
                                + GROUP
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => addOrderByField(field)}>
                                + ORDER
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </ScrollArea>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Structured SQL Editor</CardTitle>
              <CardDescription>通过固定槽位构造查询。SQL Preview 为前端预览，校验结果以后端返回为准。</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="sql-from">FROM</Label>
                <select
                  id="sql-from"
                  value={queryDraft.from ?? ""}
                  onChange={(event) => handleSwitchTable(event.target.value)}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                >
                  {tables.map((table) => (
                    <option key={table.tableName} value={table.tableName}>
                      {table.label} ({table.tableName})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <Label>SELECT</Label>
                <div className="flex flex-wrap gap-2 rounded-lg border border-border/60 p-3">
                  {queryDraft.select.length === 0 ? (
                    <div className="text-sm text-muted-foreground">当前为空，执行时将自动使用该视图的默认安全字段。</div>
                  ) : (
                    queryDraft.select.map((item) => (
                      <Badge key={item} variant="secondary" className="gap-2 px-3 py-1">
                        <span>{item}</span>
                        <button
                          type="button"
                          onClick={() =>
                            updateQueryDraft((current) => ({
                              ...current,
                              select: current.select.filter((candidate) => candidate !== item),
                            }))
                          }
                        >
                          ×
                        </button>
                      </Badge>
                    ))
                  )}
                </div>
                <div className="flex flex-col gap-2 md:flex-row">
                  <Input
                    value={aggregateInput}
                    onChange={(event) => setAggregateInput(event.target.value)}
                    placeholder="例如：count(*) as total"
                  />
                  <Button variant="outline" onClick={() => addSelectExpression(aggregateInput)}>
                    添加聚合表达式
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label>WHERE</Label>
                <div className="space-y-3 rounded-lg border border-border/60 p-3">
                  {queryDraft.where.length === 0 ? (
                    <div className="text-sm text-muted-foreground">未添加筛选条件。</div>
                  ) : (
                    queryDraft.where.map((condition, index) => (
                      <div key={`${condition.field}-${index}`} className="grid gap-2 rounded-lg border border-border/60 p-3 md:grid-cols-[90px_1fr_140px_1fr_1fr_48px]">
                        <select
                          value={index === 0 ? "AND" : condition.logic ?? "AND"}
                          onChange={(event) =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, logic: event.target.value as "AND" | "OR" }
                                  : item,
                              ),
                            }))
                          }
                          className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                          disabled={index === 0}
                        >
                          <option value="AND">AND</option>
                          <option value="OR">OR</option>
                        </select>
                        <select
                          value={condition.field}
                          onChange={(event) =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.map((item, itemIndex) =>
                                itemIndex === index ? { ...item, field: event.target.value } : item,
                              ),
                            }))
                          }
                          className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                        >
                          {currentTableFields.map((field) => (
                            <option key={makeFieldRef(field)} value={makeFieldRef(field)}>
                              {field.label} ({field.fieldName})
                            </option>
                          ))}
                        </select>
                        <select
                          value={condition.operator}
                          onChange={(event) =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, operator: event.target.value as SqlConsoleWhereCondition["operator"] }
                                  : item,
                              ),
                            }))
                          }
                          className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                        >
                          {operatorOptions.map((operator) => (
                            <option key={operator} value={operator}>
                              {operator}
                            </option>
                          ))}
                        </select>
                        <Input
                          value={Array.isArray(condition.value) ? condition.value.join(",") : String(condition.value ?? "")}
                          onChange={(event) =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.map((item, itemIndex) =>
                                itemIndex === index
                                  ? {
                                      ...item,
                                      value:
                                        item.operator === "in" || item.operator === "not in"
                                          ? event.target.value.split(",").map((value) => value.trim()).filter(Boolean)
                                          : parseValueFromText(event.target.value),
                                    }
                                  : item,
                              ),
                            }))
                          }
                          placeholder="值"
                          disabled={condition.operator === "is null" || condition.operator === "is not null"}
                        />
                        <Input
                          value={String(condition.secondValue ?? "")}
                          onChange={(event) =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.map((item, itemIndex) =>
                                itemIndex === index
                                  ? { ...item, secondValue: parseValueFromText(event.target.value) }
                                  : item,
                              ),
                            }))
                          }
                          placeholder="between 第二个值"
                          disabled={condition.operator !== "between"}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            updateQueryDraft((current) => ({
                              ...current,
                              where: current.where.filter((_, itemIndex) => itemIndex !== index),
                            }))
                          }
                        >
                          ×
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <Label>GROUP BY</Label>
                  <div className="flex min-h-20 flex-wrap gap-2 rounded-lg border border-border/60 p-3">
                    {queryDraft.groupBy.length === 0 ? (
                      <div className="text-sm text-muted-foreground">未设置分组字段。</div>
                    ) : (
                      queryDraft.groupBy.map((item) => (
                        <Badge key={item} variant="secondary" className="gap-2 px-3 py-1">
                          <span>{item}</span>
                          <button
                            type="button"
                            onClick={() =>
                              updateQueryDraft((current) => ({
                                ...current,
                                groupBy: current.groupBy.filter((candidate) => candidate !== item),
                              }))
                            }
                          >
                            ×
                          </button>
                        </Badge>
                      ))
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>ORDER BY</Label>
                  <div className="space-y-2 rounded-lg border border-border/60 p-3">
                    {queryDraft.orderBy.length === 0 ? (
                      <div className="text-sm text-muted-foreground">未设置排序。</div>
                    ) : (
                      queryDraft.orderBy.map((item, index) => (
                        <div key={`${item.field}-${index}`} className="grid gap-2 md:grid-cols-[1fr_120px_48px]">
                          <Input
                            value={item.field}
                            onChange={(event) =>
                              updateQueryDraft((current) => ({
                                ...current,
                                orderBy: current.orderBy.map((candidate, candidateIndex) =>
                                  candidateIndex === index ? { ...candidate, field: event.target.value } : candidate,
                                ),
                              }))
                            }
                          />
                          <select
                            value={item.direction}
                            onChange={(event) =>
                              updateQueryDraft((current) => ({
                                ...current,
                                orderBy: current.orderBy.map((candidate, candidateIndex) =>
                                  candidateIndex === index
                                    ? { ...candidate, direction: event.target.value as "asc" | "desc" }
                                    : candidate,
                                ),
                              }))
                            }
                            className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                          >
                            <option value="asc">ASC</option>
                            <option value="desc">DESC</option>
                          </select>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              updateQueryDraft((current) => ({
                                ...current,
                                orderBy: current.orderBy.filter((_, candidateIndex) => candidateIndex !== index),
                              }))
                            }
                          >
                            ×
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="sql-limit">LIMIT</Label>
                  <Input
                    id="sql-limit"
                    type="number"
                    min={1}
                    max={schemaPayload.maxLimit}
                    value={queryDraft.limit}
                    onChange={(event) =>
                      updateQueryDraft((current) => ({
                        ...current,
                        limit: Number(event.target.value || 100),
                      }))
                    }
                  />
                </div>
                <div className="space-y-2 lg:col-span-2">
                  <Label>高级能力</Label>
                  <div className="rounded-lg border border-dashed border-border/60 px-3 py-3 text-sm text-muted-foreground">
                    JOIN / HAVING 会在后续版本开放；当前仅支持单视图查询、筛选、分组、排序和聚合。
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="sql-preview">SQL Preview</Label>
                  <Button variant="ghost" size="sm" onClick={() => void copySql()}>
                    <Copy className="mr-2 size-4" />
                    复制 SQL
                  </Button>
                </div>
                <Textarea id="sql-preview" value={previewSql} readOnly className="min-h-[180px] font-mono text-xs" />
              </div>

              {validation?.warnings?.length ? (
                <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
                  {validation.warnings.map((warning) => (
                    <div key={warning}>{warning}</div>
                  ))}
                </div>
              ) : null}

              {validation?.errors?.length ? (
                <div className="space-y-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
                  {validation.errors.map((error) => (
                    <div key={error}>{error}</div>
                  ))}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={() => void runValidation()} disabled={validating || running}>
                  {validating ? <Loader2 className="mr-2 size-4 animate-spin" /> : <RefreshCw className="mr-2 size-4" />}
                  校验 SQL
                </Button>
                <Button onClick={() => void runQuery()} disabled={running || validating}>
                  {running ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Play className="mr-2 size-4" />}
                  执行查询
                </Button>
                <Button variant="ghost" onClick={resetQuery}>
                  重置
                </Button>
              </div>
            </CardContent>
          </Card>

          <Card className="border-border/60">
            <CardHeader>
              <CardTitle>Query Result</CardTitle>
              <CardDescription>
                {queryResult
                  ? `返回 ${queryResult.rowCount} 行，用时 ${queryResult.elapsedMs}ms${queryResult.truncated ? "，结果已按 LIMIT 截断" : ""}`
                  : "查询执行后，结果会展示在这里。"}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {queryResult ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={exportCsv}>
                      <Download className="mr-2 size-4" />
                      导出 CSV
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void exportXlsx()}>
                      <FileSpreadsheet className="mr-2 size-4" />
                      导出 XLSX
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void copyResult()}>
                      <Copy className="mr-2 size-4" />
                      复制结果
                    </Button>
                  </div>

                  <div className="flex flex-wrap gap-2 rounded-lg border border-border/60 p-3">
                    {queryResult.columns.map((column) => (
                      <label key={column.key} className="inline-flex items-center gap-2 rounded-md border border-border/60 px-3 py-2 text-sm">
                        <input
                          type="checkbox"
                          checked={columnVisibility[column.key] !== false}
                          onChange={(event) =>
                            setColumnVisibility((current) => ({
                              ...current,
                              [column.key]: event.target.checked,
                            }))
                          }
                        />
                        <span>{column.label}</span>
                      </label>
                    ))}
                  </div>

                  <ScrollArea className="h-[460px] rounded-lg border border-border/60">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {visibleColumns.map((column) => (
                            <TableHead key={column.key}>{column.label}</TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {queryResult.rows.map((row, rowIndex) => (
                          <TableRow key={rowIndex}>
                            {visibleColumns.map((column) => (
                              <TableCell key={column.key} className="max-w-[280px] align-top">
                                <div className="whitespace-pre-wrap break-all text-sm">
                                  {inferCellText(row[column.key])}
                                </div>
                              </TableCell>
                            ))}
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ScrollArea>
                </>
              ) : (
                <div className="rounded-lg border border-dashed border-border/60 px-4 py-8 text-sm text-muted-foreground">
                  查询执行后，结果将显示在这里。
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
