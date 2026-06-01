"use client";

import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  getSensitiveDebugDetectedAt,
  hasSensitiveDebugDetected,
} from "@/lib/security/client-security-event";
import type {
  SecurityActionReceiptView,
  SecurityActionView,
  SecurityListPayload,
} from "@/lib/security/types";

function formatDateTime(value: string | null) {
  if (!value) return "-";
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "failed") return "destructive";
  if (status === "success") return "secondary";
  if (status === "pending" || status === "executing") return "default";
  return "outline";
}

interface ActionDetailPayload {
  action: SecurityActionView;
  receipts: SecurityActionReceiptView[];
}

const initialCreateForm = {
  sourceAlertId: "",
  actionType: "rate_limit_ip",
  targetType: "ip",
  targetValue: "",
  ttlSeconds: "1800",
  reason: "",
  confirmText: "",
};

export function SecurityActionTable() {
  const [payload, setPayload] = useState<SecurityListPayload<SecurityActionView>>({
    total: 0,
    page: 1,
    pageSize: 50,
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [form, setForm] = useState(initialCreateForm);
  const [selected, setSelected] = useState<ActionDetailPayload | null>(null);

  const debugDetected = hasSensitiveDebugDetected();
  const debugDetectedAt = getSensitiveDebugDetectedAt();

  const fetchActions = async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/security/actions?page_size=100", {
        cache: "no-store",
      });
      const data = (await response.json()) as
        | SecurityListPayload<SecurityActionView>
        | { message?: string };
      if (!response.ok) {
        throw new Error((data as { message?: string }).message ?? "读取动作失败");
      }
      setPayload(data as SecurityListPayload<SecurityActionView>);
    } catch (error) {
      console.error("[SecurityActionTable] fetch failed:", error);
    } finally {
      setLoading(false);
    }
  };

  const openDetail = async (actionId: string) => {
    try {
      const response = await fetch(`/api/admin/security/actions/${actionId}`, {
        cache: "no-store",
      });
      const data = (await response.json()) as ActionDetailPayload | { message?: string };
      if (!response.ok) {
        throw new Error((data as { message?: string }).message ?? "读取动作详情失败");
      }
      setSelected(data as ActionDetailPayload);
    } catch (error) {
      console.error("[SecurityActionTable] detail failed:", error);
    }
  };

  const createAction = async () => {
    if (!form.targetValue.trim()) return;
    if (!form.reason.trim()) return;

    if (debugDetected && form.confirmText.trim() !== "BLOCK") {
      return;
    }

    setActing("create");
    try {
      const response = await fetch("/api/admin/security/actions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceAlertId: form.sourceAlertId.trim() || null,
          actionType: form.actionType.trim(),
          targetType: form.targetType.trim(),
          targetValue: form.targetValue.trim(),
          ttlSeconds: Number(form.ttlSeconds) || null,
          reason: form.reason.trim(),
          metadata: {
            client_debug_detected: debugDetected,
            client_debug_detected_at: debugDetectedAt
              ? new Date(debugDetectedAt).toISOString()
              : null,
          },
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "创建动作失败");
      }
      setForm(initialCreateForm);
      await fetchActions();
    } catch (error) {
      console.error("[SecurityActionTable] create failed:", error);
    } finally {
      setActing(null);
    }
  };

  const executeAction = async (action: SecurityActionView) => {
    if (debugDetected) {
      const promptValue = window.prompt(
        "检测到当前环境存在调试行为。请输入 BLOCK 以继续执行动作。",
      );
      if (promptValue !== "BLOCK") {
        return;
      }
    }

    setActing(`execute:${action.id}`);
    try {
      const response = await fetch(`/api/admin/security/actions/${action.id}/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          detail: "manual execute from admin security actions",
          metadata: {
            client_debug_detected: debugDetected,
            client_debug_detected_at: debugDetectedAt
              ? new Date(debugDetectedAt).toISOString()
              : null,
          },
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "执行失败");
      }
      await fetchActions();
    } catch (error) {
      console.error("[SecurityActionTable] execute failed:", error);
    } finally {
      setActing(null);
    }
  };

  const rollbackAction = async (action: SecurityActionView) => {
    setActing(`rollback:${action.id}`);
    try {
      const response = await fetch(`/api/admin/security/actions/${action.id}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          detail: "manual rollback from admin security actions",
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "回滚失败");
      }
      await fetchActions();
    } catch (error) {
      console.error("[SecurityActionTable] rollback failed:", error);
    } finally {
      setActing(null);
    }
  };

  const empty = useMemo(
    () => !loading && payload.items.length === 0,
    [loading, payload.items.length],
  );

  return (
    <div className="space-y-4">
      <Card className="border-border/60">
        <CardHeader>
          <CardTitle>创建动作</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {debugDetected ? (
            <div className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              检测到调试环境：敏感动作必须二次确认（输入 BLOCK）。
            </div>
          ) : null}

          <div className="grid gap-3 md:grid-cols-2">
            <Input
              placeholder="sourceAlertId（可选）"
              value={form.sourceAlertId}
              onChange={(e) => setForm((prev) => ({ ...prev, sourceAlertId: e.target.value }))}
            />
            <Input
              placeholder="actionType"
              value={form.actionType}
              onChange={(e) => setForm((prev) => ({ ...prev, actionType: e.target.value }))}
            />
            <Input
              placeholder="targetType（如 ip/user）"
              value={form.targetType}
              onChange={(e) => setForm((prev) => ({ ...prev, targetType: e.target.value }))}
            />
            <Input
              placeholder="targetValue"
              value={form.targetValue}
              onChange={(e) => setForm((prev) => ({ ...prev, targetValue: e.target.value }))}
            />
            <Input
              placeholder="ttlSeconds（可选）"
              value={form.ttlSeconds}
              onChange={(e) => setForm((prev) => ({ ...prev, ttlSeconds: e.target.value }))}
            />
            {debugDetected ? (
              <Input
                placeholder="输入 BLOCK 确认"
                value={form.confirmText}
                onChange={(e) => setForm((prev) => ({ ...prev, confirmText: e.target.value }))}
              />
            ) : null}
          </div>
          <Textarea
            placeholder="处置原因"
            value={form.reason}
            onChange={(e) => setForm((prev) => ({ ...prev, reason: e.target.value }))}
          />
          <div className="flex justify-end">
            <Button onClick={() => void createAction()} disabled={acting !== null}>
              创建动作
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border/60">
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>动作列表（最近 100 条）</CardTitle>
          <Button variant="outline" size="sm" onClick={() => void fetchActions()} disabled={loading}>
            {loading ? (
              <Loader2 className="mr-2 size-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 size-4" />
            )}
            刷新
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="text-sm text-muted-foreground">共 {payload.total} 条</div>
          <div className="overflow-x-auto rounded-xl border border-border/60">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>创建时间</TableHead>
                  <TableHead>动作类型</TableHead>
                  <TableHead>目标</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>过期时间</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {payload.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap text-xs">
                      {formatDateTime(item.createdAt)}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{item.actionType}</TableCell>
                    <TableCell className="font-mono text-xs">
                      {item.targetType}:{item.targetValue}
                    </TableCell>
                    <TableCell>
                      <Badge variant={statusVariant(item.status)}>{item.status}</Badge>
                    </TableCell>
                    <TableCell className="text-xs">{formatDateTime(item.expiresAt)}</TableCell>
                    <TableCell className="space-x-1 text-right">
                      <Button variant="ghost" size="sm" onClick={() => void openDetail(item.id)}>
                        回执
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={acting !== null || item.status === "success"}
                        onClick={() => void executeAction(item)}
                      >
                        执行
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={acting !== null || item.status === "rolled_back"}
                        onClick={() => void rollbackAction(item)}
                      >
                        回滚
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {empty ? (
                  <TableRow>
                    <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                      暂无动作
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>动作详情与回执</DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {selected?.action.id}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[420px] overflow-auto rounded-md bg-muted p-3 text-xs">
            {selected ? JSON.stringify(selected, null, 2) : ""}
          </pre>
        </DialogContent>
      </Dialog>
    </div>
  );
}
