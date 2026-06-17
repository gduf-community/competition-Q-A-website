"use client";

import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { fetchWithCsrf } from "@/lib/security/csrf-client";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { SecurityAlertView, SecurityListPayload } from "@/lib/security/types";

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "new") return "destructive";
  if (status === "ack") return "default";
  if (status === "resolved") return "secondary";
  return "outline";
}

function severityVariant(severity: string): "default" | "secondary" | "destructive" | "outline" {
  if (severity === "critical" || severity === "high") return "destructive";
  if (severity === "medium") return "default";
  if (severity === "low") return "secondary";
  return "outline";
}

function buildCountLabel(visibleCount: number, totalCount: number, noun: string) {
  if (totalCount > visibleCount) {
    return `当前显示 ${visibleCount} / 共 ${totalCount} 条${noun}`;
  }
  return `共 ${totalCount} 条${noun}`;
}

export function SecurityAlertTable() {
  const [payload, setPayload] = useState<SecurityListPayload<SecurityAlertView>>({
    total: 0,
    page: 1,
    pageSize: 50,
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [selected, setSelected] = useState<SecurityAlertView | null>(null);

  const fetchAlerts = async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/security/alerts?page_size=100", {
        cache: "no-store",
      });
      const data = (await response.json()) as
        | SecurityListPayload<SecurityAlertView>
        | { message?: string };
      if (!response.ok) {
        throw new Error((data as { message?: string }).message ?? "读取告警失败");
      }
      setPayload(data as SecurityListPayload<SecurityAlertView>);
    } catch (error) {
      console.error("[SecurityAlertTable] failed:", error);
    } finally {
      setLoading(false);
    }
  };

  const submitStatus = async (id: string, action: "ack" | "ignore" | "resolve") => {
    setActing(`${id}:${action}`);
    try {
      const response = await fetchWithCsrf(`/api/admin/security/alerts/${id}/${action}`, {
        method: "POST",
      });
      if (!response.ok) {
        const data = (await response.json()) as { message?: string };
        throw new Error(data.message ?? "更新告警状态失败");
      }
      await fetchAlerts();
    } catch (error) {
      console.error("[SecurityAlertTable] action failed:", error);
    } finally {
      setActing(null);
    }
  };

  const empty = useMemo(
    () => !loading && payload.items.length === 0,
    [loading, payload.items.length],
  );

  return (
    <Card className="border-border/60">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>告警中心（自动规则刷新）</CardTitle>
        <Button variant="outline" size="sm" onClick={() => void fetchAlerts()} disabled={loading}>
          {loading ? (
            <Loader2 className="mr-2 size-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 size-4" />
          )}
          刷新
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="text-sm text-muted-foreground">
          {buildCountLabel(payload.items.length, payload.total, "告警")}
        </div>
        <div className="overflow-x-auto rounded-xl border border-border/60">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>更新时间</TableHead>
                <TableHead>告警类型</TableHead>
                <TableHead>等级</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>目标</TableHead>
                <TableHead>规则</TableHead>
                <TableHead>事件数</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payload.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {formatDateTime(item.updatedAt)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.alertType}</TableCell>
                  <TableCell>
                    <Badge variant={severityVariant(item.severity)}>{item.severity}</Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={statusVariant(item.status)}>{item.status}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">
                    {item.targetType}:{item.targetValue}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.ruleId}</TableCell>
                  <TableCell>{item.eventCount}</TableCell>
                  <TableCell className="space-x-1 text-right">
                    <Button variant="ghost" size="sm" onClick={() => setSelected(item)}>
                      查看
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={acting !== null || item.status !== "new"}
                      onClick={() => void submitStatus(item.id, "ack")}
                    >
                      确认
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={acting !== null || item.status === "resolved"}
                      onClick={() => void submitStatus(item.id, "resolve")}
                    >
                      解决
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={acting !== null || item.status === "ignored"}
                      onClick={() => void submitStatus(item.id, "ignore")}
                    >
                      忽略
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {empty ? (
                <TableRow>
                  <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                    暂无告警
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
      </CardContent>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>告警详情</DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {selected?.id}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[420px] overflow-auto rounded-md bg-muted p-3 text-xs">
            {selected ? JSON.stringify(selected, null, 2) : ""}
          </pre>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
