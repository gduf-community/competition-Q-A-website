"use client";

import { useMemo, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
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
import type { SecurityEventView, SecurityListPayload } from "@/lib/security/types";

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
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
      console.error("[SecurityEventTable] failed:", error);
    } finally {
      setLoading(false);
    }
  };

  const empty = useMemo(
    () => !loading && payload.items.length === 0,
    [loading, payload.items.length],
  );

  return (
    <Card className="border-border/60">
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>安全事件（最近 100 条）</CardTitle>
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
        <div className="text-sm text-muted-foreground">共 {payload.total} 条</div>
        <div className="overflow-x-auto rounded-xl border border-border/60">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead>
                <TableHead>事件类型</TableHead>
                <TableHead>等级</TableHead>
                <TableHead>来源</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>用户</TableHead>
                <TableHead>路径</TableHead>
                <TableHead>状态码</TableHead>
                <TableHead className="text-right">详情</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {payload.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {formatDateTime(item.createdAt)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{item.eventType}</TableCell>
                  <TableCell>
                    <Badge variant={severityVariant(item.severity)}>{item.severity}</Badge>
                  </TableCell>
                  <TableCell>{item.source}</TableCell>
                  <TableCell className="font-mono text-xs">{item.ip ?? "-"}</TableCell>
                  <TableCell className="font-mono text-xs">{item.userId ?? "-"}</TableCell>
                  <TableCell className="max-w-[280px] truncate text-xs">{item.path ?? "-"}</TableCell>
                  <TableCell>{item.status ?? "-"}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setSelected(item)}>
                      查看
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
