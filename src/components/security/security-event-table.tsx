"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";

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
import {
  getFriendlyUiMessage,
  reportSecurityUiIssue,
} from "@/lib/security/security-ui-monitor";
import {
  getSecurityEventTypeLabel,
  getSecuritySeverityLabel,
  getSecuritySourceLabel,
  getSituationReasonLabel,
} from "@/lib/security/security-display";
import type { SecurityEventView, SecurityListPayload } from "@/lib/security/types";

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function severityVariant(severity: string): "default" | "secondary" | "destructive" | "outline" {
  if (severity === "critical" || severity === "high") return "destructive";
  if (severity === "medium") return "default";
  if (severity === "low") return "secondary";
  return "outline";
}

export function SecurityEventTable() {
  const [payload, setPayload] = useState<SecurityListPayload<SecurityEventView>>({
    total: 0,
    page: 1,
    pageSize: 50,
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<SecurityEventView | null>(null);

  const fetchEvents = async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/security/events?page_size=100", {
        cache: "no-store",
      });
      const data = (await response.json()) as
        | SecurityListPayload<SecurityEventView>
        | { message?: string };
      if (!response.ok) {
        throw new Error((data as { message?: string }).message ?? "读取事件失败");
      }
      setPayload(data as SecurityListPayload<SecurityEventView>);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown";
      toast.error(getFriendlyUiMessage("读取事件列表"));
      void reportSecurityUiIssue({
        eventType: "security.ui.load_failed",
        summary: "读取安全事件列表失败",
        metadata: {
          module: "security_event_table",
          detail,
        },
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchEvents();
    }, 0);

    return () => {
      window.clearTimeout(timer);
    };
  }, []);

  const empty = useMemo(
    () => !loading && payload.items.length === 0,
    [loading, payload.items.length],
  );

  return (
    <Card className="border-border/60">
      <CardHeader className="flex flex-row items-center justify-between">
        <div className="space-y-1">
          <CardTitle>事件列表（最近 100 条）</CardTitle>
          <p className="text-sm text-muted-foreground">
            已汇总策略拦截、后台异常、登录风险与浏览器安全探针事件。
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void fetchEvents()} disabled={loading}>
          {loading ? (
            <Loader2 className="mr-2 size-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-2 size-4" />
          )}
          刷新
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="text-sm text-muted-foreground">共 {payload.total} 条事件</div>
        <div className="overflow-x-auto rounded-xl border border-border/60">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>事件名称</TableHead>
                <TableHead>事件级别</TableHead>
                <TableHead>事件来源</TableHead>
                <TableHead>访问 IP</TableHead>
                <TableHead>关联用户</TableHead>
                <TableHead>命中路径</TableHead>
                <TableHead>处理结果</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payload.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {formatDateTime(item.createdAt)}
                  </TableCell>
                  <TableCell className="min-w-[180px]">
                    <div className="font-medium">{getSecurityEventTypeLabel(item.eventType)}</div>
                    <div className="text-xs text-muted-foreground">
                      {item.ruleMessage
                        ? getSituationReasonLabel(item.ruleMessage)
                        : item.path
                          ? `关联路径：${item.path}`
                          : "已写入后台事件审计"}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={severityVariant(item.severity)}>
                      {getSecuritySeverityLabel(item.severity)}
                    </Badge>
                  </TableCell>
                  <TableCell>{getSecuritySourceLabel(item.source)}</TableCell>
                  <TableCell className="font-mono text-xs">{item.ip ?? "-"}</TableCell>
                  <TableCell className="font-mono text-xs">{item.userId ?? "-"}</TableCell>
                  <TableCell className="max-w-[220px] truncate text-xs">{item.path ?? "-"}</TableCell>
                  <TableCell>{item.status ? `${item.status}` : "未返回状态码"}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setSelected(item)}>
                      查看详情
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
              {empty ? (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
                    暂无安全事件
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
            <DialogTitle>事件详情</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              事件编号：{selected?.id ?? "-"}
            </DialogDescription>
          </DialogHeader>
          {selected ? (
            <div className="grid gap-3 text-sm md:grid-cols-2">
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">事件名称</p>
                <p className="mt-1 font-medium">{getSecurityEventTypeLabel(selected.eventType)}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">事件级别</p>
                <p className="mt-1 font-medium">{getSecuritySeverityLabel(selected.severity)}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">事件来源</p>
                <p className="mt-1 font-medium">{getSecuritySourceLabel(selected.source)}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">发生时间</p>
                <p className="mt-1 font-medium">{formatDateTime(selected.createdAt)}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">访问 IP</p>
                <p className="mt-1 font-mono text-xs">{selected.ip ?? "-"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">关联用户</p>
                <p className="mt-1 font-mono text-xs">{selected.userId ?? "-"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">请求方式</p>
                <p className="mt-1 font-medium">{selected.method ?? "未记录"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">状态码</p>
                <p className="mt-1 font-medium">{selected.status ?? "未返回"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3 md:col-span-2">
                <p className="text-xs text-muted-foreground">命中路径</p>
                <p className="mt-1 break-all">{selected.path ?? "未记录"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3 md:col-span-2">
                <p className="text-xs text-muted-foreground">事件说明</p>
                <p className="mt-1">
                  {selected.ruleMessage
                    ? getSituationReasonLabel(selected.ruleMessage)
                    : "未记录补充说明"}
                </p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">请求来源域名</p>
                <p className="mt-1 break-all">{selected.origin ?? "未记录"}</p>
              </div>
              <div className="rounded-lg border border-border/60 p-3">
                <p className="text-xs text-muted-foreground">引用来源</p>
                <p className="mt-1 break-all">{selected.referer ?? "未记录"}</p>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
