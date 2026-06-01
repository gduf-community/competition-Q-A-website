"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Ban,
  Copy,
  Globe2,
  ListFilter,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";

import type {
  SituationAccessLogView,
  SituationAccessPolicyView,
  SituationMapView,
  SituationOverviewView,
  SituationWhitelistEntryView,
} from "@/lib/security/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type TrendWindow = "fiveMinutes" | "oneHour" | "twentyFourHours";
type EventRiskFilter = "all" | SituationAccessLogView["riskLevel"];
type EventStatusFilter = "all" | "blocked" | "allowed";

const trendLabels: Record<TrendWindow, string> = {
  fiveMinutes: "近 5 分钟",
  oneHour: "近 1 小时",
  twentyFourHours: "近 24 小时",
};

const riskLabelMap: Record<SituationAccessLogView["riskLevel"], string> = {
  low: "低风险",
  medium: "中风险",
  high: "高风险",
  critical: "严重风险",
};

const mapProjection = {
  minLng: 73,
  maxLng: 136,
  minLat: 18,
  maxLat: 54,
  width: 960,
  height: 480,
  padding: 28,
};

const serverLocation = {
  lng: 113.2644,
  lat: 23.1291,
  label: "服务器（广州）",
};

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("zh-CN", { hour12: false });
}

function formatPercent(value: number) {
  return `${value.toFixed(1)}%`;
}

function riskVariant(level: string): "default" | "secondary" | "destructive" | "outline" {
  if (level === "critical" || level === "high") return "destructive";
  if (level === "medium") return "default";
  if (level === "low") return "secondary";
  return "outline";
}

function statusBadgeVariant(isBlocked: boolean) {
  return isBlocked ? "destructive" : "secondary";
}

function riskStrokeColor(level: SituationAccessLogView["riskLevel"]) {
  if (level === "critical") return "#ef4444";
  if (level === "high") return "#f97316";
  if (level === "medium") return "#3b82f6";
  return "#22c55e";
}

function projectPoint(lng: number, lat: number) {
  const { minLng, maxLng, minLat, maxLat, width, height, padding } = mapProjection;
  const x = padding + ((lng - minLng) / (maxLng - minLng)) * (width - padding * 2);
  const y = padding + ((maxLat - lat) / (maxLat - minLat)) * (height - padding * 2);
  return { x, y };
}

function buildArcPath(from: { x: number; y: number }, to: { x: number; y: number }) {
  const midX = (from.x + to.x) / 2;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const curveHeight = Math.max(20, distance * 0.18);
  const controlY = Math.min(from.y, to.y) - curveHeight;
  return `M ${from.x} ${from.y} Q ${midX} ${controlY} ${to.x} ${to.y}`;
}

export function SecuritySituationDashboard() {
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<SituationOverviewView | null>(null);
  const [mapData, setMapData] = useState<SituationMapView | null>(null);
  const [events, setEvents] = useState<SituationAccessLogView[]>([]);
  const [policy, setPolicy] = useState<SituationAccessPolicyView | null>(null);
  const [whitelist, setWhitelist] = useState<SituationWhitelistEntryView[]>([]);
  const [trendWindow, setTrendWindow] = useState<TrendWindow>("oneHour");
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [addingWhitelist, setAddingWhitelist] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [eventKeyword, setEventKeyword] = useState("");
  const [eventRisk, setEventRisk] = useState<EventRiskFilter>("all");
  const [eventStatus, setEventStatus] = useState<EventStatusFilter>("all");
  const [form, setForm] = useState({
    ipCidr: "",
    remark: "",
    expiresAt: "",
  });

  const loadCoreData = async () => {
    const [overviewRes, mapRes, eventsRes, policyRes, whitelistRes] = await Promise.all([
      fetch("/api/admin/security/situation/overview", { cache: "no-store" }),
      fetch("/api/admin/security/situation/map", { cache: "no-store" }),
      fetch("/api/admin/security/situation/events?page_size=120", { cache: "no-store" }),
      fetch("/api/admin/security/access-policy", { cache: "no-store" }),
      fetch("/api/admin/security/ip-whitelist", { cache: "no-store" }),
    ]);

    if (!overviewRes.ok || !mapRes.ok || !eventsRes.ok || !policyRes.ok || !whitelistRes.ok) {
      throw new Error("读取态势感知数据失败");
    }

    const overviewJson = (await overviewRes.json()) as SituationOverviewView;
    const mapJson = (await mapRes.json()) as SituationMapView;
    const eventsJson = (await eventsRes.json()) as { items: SituationAccessLogView[] };
    const policyJson = (await policyRes.json()) as { policy: SituationAccessPolicyView };
    const whitelistJson = (await whitelistRes.json()) as {
      items: SituationWhitelistEntryView[];
    };

    setOverview(overviewJson);
    setMapData(mapJson);
    setEvents(eventsJson.items);
    setPolicy(policyJson.policy);
    setWhitelist(whitelistJson.items);
  };

  const reload = async () => {
    setLoading(true);
    try {
      await loadCoreData();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "刷新失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      try {
        await loadCoreData();
      } catch (error) {
        if (!cancelled) {
          toast.error(error instanceof Error ? error.message : "初始化失败");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      void fetch("/api/admin/security/situation/overview", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (json) {
            setOverview(json as SituationOverviewView);
          }
        })
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/admin/security/situation/live");
    source.addEventListener("access", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as SituationAccessLogView;
        setEvents((prev) => [parsed, ...prev].slice(0, 200));
      } catch {
        // ignore parse errors
      }
    });
    source.onerror = () => {
      source.close();
    };
    return () => source.close();
  }, []);

  const trendData = useMemo(() => {
    if (!overview) return [];
    return overview.trends[trendWindow];
  }, [overview, trendWindow]);

  const metrics = useMemo(() => {
    const todayTotal = overview?.today.total ?? 0;
    const todayBlocked = overview?.today.blocked ?? 0;
    const window24 = overview?.windows.twentyFourHours;
    const total24h = window24?.total ?? 0;
    const blocked24h = window24?.blocked ?? 0;
    const blockedRate24h = total24h > 0 ? (blocked24h / total24h) * 100 : 0;
    const guangdongRatio =
      (mapData?.stats.total ?? 0) > 0
        ? ((mapData?.stats.guangdong ?? 0) / (mapData?.stats.total ?? 1)) * 100
        : 0;
    const highRiskCount = (overview?.riskDistribution ?? []).reduce((sum, item) => {
      const level = item.riskLevel.toLowerCase();
      if (level === "high" || level === "critical") {
        return sum + item.count;
      }
      return sum;
    }, 0);

    return {
      todayTotal,
      todayBlocked,
      total24h,
      blocked24h,
      blockedRate24h,
      guangdongRatio,
      highRiskCount,
    };
  }, [overview, mapData]);

  const reasonDistribution = useMemo(() => {
    const counter = new Map<string, number>();
    for (const item of events) {
      const key = item.reason?.trim() || `${riskLabelMap[item.riskLevel]}命中`;
      counter.set(key, (counter.get(key) ?? 0) + 1);
    }
    return [...counter.entries()]
      .map(([reason, count]) => ({
        reason: reason.length > 14 ? `${reason.slice(0, 14)}...` : reason,
        count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);
  }, [events]);

  const projectedServer = useMemo(
    () => projectPoint(serverLocation.lng, serverLocation.lat),
    [],
  );

  const arcConnections = useMemo(() => {
    return (mapData?.points ?? []).slice(0, 70).map((point) => {
      const source = projectPoint(point.lng, point.lat);
      return {
        ...point,
        source,
        target: projectedServer,
        path: buildArcPath(source, projectedServer),
      };
    });
  }, [mapData, projectedServer]);

  const filteredEvents = useMemo(() => {
    const keyword = eventKeyword.trim().toLowerCase();
    return events.filter((item) => {
      if (eventRisk !== "all" && item.riskLevel !== eventRisk) return false;
      if (eventStatus === "blocked" && !item.isBlocked) return false;
      if (eventStatus === "allowed" && item.isBlocked) return false;
      if (!keyword) return true;
      const matchesPath = item.path?.toLowerCase().includes(keyword);
      const matchesIp = item.maskedIp.toLowerCase().includes(keyword);
      const matchesReason = item.reason?.toLowerCase().includes(keyword);
      const matchesRegion = `${item.province ?? ""}${item.city ?? ""}`.toLowerCase().includes(keyword);
      return Boolean(matchesPath || matchesIp || matchesReason || matchesRegion);
    });
  }, [events, eventKeyword, eventRisk, eventStatus]);

  const selectedEvent = useMemo(
    () => filteredEvents.find((item) => item.id === selectedEventId) ?? filteredEvents[0] ?? null,
    [filteredEvents, selectedEventId],
  );

  const highRiskTimeline = useMemo(() => {
    return filteredEvents
      .filter((item) => item.riskLevel === "high" || item.riskLevel === "critical")
      .slice(0, 10);
  }, [filteredEvents]);

  const savePolicy = async () => {
    if (!policy) return;
    setSavingPolicy(true);
    try {
      const response = await fetch("/api/admin/security/access-policy", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          enabled: policy.enabled,
          config: policy.config,
        }),
      });
      const data = (await response.json()) as { message?: string; policy?: SituationAccessPolicyView };
      if (!response.ok || !data.policy) {
        throw new Error(data.message ?? "保存策略失败");
      }
      setPolicy(data.policy);
      toast.success("访问策略已更新");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSavingPolicy(false);
    }
  };

  const addWhitelist = async () => {
    if (!form.ipCidr.trim()) {
      toast.error("请填写 IP 或 CIDR");
      return;
    }
    setAddingWhitelist(true);
    try {
      const response = await fetch("/api/admin/security/ip-whitelist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ipCidr: form.ipCidr.trim(),
          remark: form.remark.trim() || null,
          expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : null,
        }),
      });
      const data = (await response.json()) as {
        message?: string;
        item?: SituationWhitelistEntryView;
      };
      if (!response.ok || !data.item) {
        throw new Error(data.message ?? "新增白名单失败");
      }
      setWhitelist((prev) => [data.item, ...prev]);
      setForm({ ipCidr: "", remark: "", expiresAt: "" });
      toast.success("已添加白名单");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "新增失败");
    } finally {
      setAddingWhitelist(false);
    }
  };

  const removeWhitelist = async (id: number) => {
    try {
      const response = await fetch(`/api/admin/security/ip-whitelist/${id}`, {
        method: "DELETE",
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "删除失败");
      }
      setWhitelist((prev) => prev.filter((item) => item.id !== id));
      toast.success("已删除白名单");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "删除失败");
    }
  };

  const fillWhitelistForm = (eventItem: SituationAccessLogView) => {
    setForm((prev) => ({
      ...prev,
      ipCidr: eventItem.ip,
      remark:
        prev.remark ||
        `来自 ${eventItem.province ?? "未知地区"}${eventItem.city ? `/${eventItem.city}` : ""} 的临时放行`,
    }));
    toast.success("已填入白名单表单，请确认后保存");
  };

  const copyEventDetail = async (eventItem: SituationAccessLogView) => {
    const payload = {
      id: eventItem.id,
      time: formatDateTime(eventItem.createdAt),
      ip: eventItem.ip,
      maskedIp: eventItem.maskedIp,
      region: `${eventItem.province ?? "未知"}/${eventItem.city ?? "-"}`,
      path: eventItem.path ?? "-",
      method: eventItem.method ?? "-",
      risk: eventItem.riskLevel,
      reason: eventItem.reason ?? "-",
      status: eventItem.isBlocked ? "blocked" : "allowed",
      whitelisted: eventItem.isWhitelisted,
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      toast.success("事件详情已复制");
    } catch {
      toast.error("复制失败，请检查浏览器权限");
    }
  };

  return (
    <div className="space-y-6 rounded-2xl border border-border/60 bg-gradient-to-br from-slate-950/[0.03] via-background to-cyan-950/[0.03] p-4 md:p-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <p className="text-sm text-muted-foreground">
          以 24 小时窗口观察访问态势，支持实时日志筛选、告警追踪和策略联动。
        </p>
        <Button variant="outline" size="sm" onClick={() => void reload()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 size-4 animate-spin" /> : <RefreshCw className="mr-2 size-4" />}
          刷新数据
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
        <Card className="border-border/60 bg-card/80">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">24h 总访问</CardTitle>
              <Globe2 className="size-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{metrics.total24h}</p>
            <p className="text-xs text-muted-foreground">近 1 小时：{overview?.windows.oneHour.total ?? 0}</p>
          </CardContent>
        </Card>
        <Card className="border-border/60 bg-card/80">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">今日访问</CardTitle>
              <Activity className="size-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{metrics.todayTotal}</p>
            <p className="text-xs text-muted-foreground">今日拦截：{metrics.todayBlocked}</p>
          </CardContent>
        </Card>
        <Card className="border-border/60 bg-card/80">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">24h 拦截率</CardTitle>
              <Ban className="size-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{formatPercent(metrics.blockedRate24h)}</p>
            <p className="text-xs text-muted-foreground">24h 拦截次数：{metrics.blocked24h}</p>
          </CardContent>
        </Card>
        <Card className="border-border/60 bg-card/80">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">高危事件</CardTitle>
              <AlertTriangle className="size-4 text-destructive" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{metrics.highRiskCount}</p>
            <p className="text-xs text-muted-foreground">高风险 + 严重风险总和</p>
          </CardContent>
        </Card>
        <Card className="border-border/60 bg-card/80">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="text-sm">广东访问占比</CardTitle>
              <ShieldAlert className="size-4 text-muted-foreground" />
            </div>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="text-2xl font-semibold">{formatPercent(metrics.guangdongRatio)}</p>
            <p className="text-xs text-muted-foreground">
              广东 {mapData?.stats.guangdong ?? 0} / 总访问 {mapData?.stats.total ?? 0}
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="border-border/60 xl:col-span-2">
          <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>访问趋势</CardTitle>
              <CardDescription>访问量与拦截量双轴观察</CardDescription>
            </div>
            <div className="flex gap-2">
              {(Object.keys(trendLabels) as TrendWindow[]).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={trendWindow === key ? "default" : "outline"}
                  onClick={() => setTrendWindow(key)}
                >
                  {trendLabels[key]}
                </Button>
              ))}
            </div>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trendData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="slot" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Area type="monotone" dataKey="total" stroke="#0ea5e9" fill="#bae6fd" name="访问数" />
                <Area type="monotone" dataKey="blocked" stroke="#ef4444" fill="#fecaca" name="拦截数" />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>风险等级分布</CardTitle>
            <CardDescription>近 24h 风险事件计数</CardDescription>
          </CardHeader>
          <CardContent className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={overview?.riskDistribution ?? []}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="riskLevel" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="count" fill="#f97316" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="border-border/60 xl:col-span-2">
          <CardHeader>
            <CardTitle>访问来源飞线（近 24 小时）</CardTitle>
            <CardDescription>来源 IP 地点指向服务器节点的弧线链路</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="overflow-hidden rounded-xl border border-border/60 bg-slate-950/[0.08]">
              <svg viewBox={`0 0 ${mapProjection.width} ${mapProjection.height}`} className="h-[280px] w-full">
                <defs>
                  <linearGradient id="map-bg-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#0f172a" stopOpacity="0.9" />
                    <stop offset="100%" stopColor="#082f49" stopOpacity="0.85" />
                  </linearGradient>
                  <radialGradient id="server-glow" cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.7" />
                    <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
                  </radialGradient>
                </defs>
                <style>{`@keyframes flowDash { to { stroke-dashoffset: -120; } }`}</style>
                <rect width={mapProjection.width} height={mapProjection.height} fill="url(#map-bg-gradient)" />
                {Array.from({ length: 8 }).map((_, index) => (
                  <line
                    key={`grid-h-${index}`}
                    x1={mapProjection.padding}
                    x2={mapProjection.width - mapProjection.padding}
                    y1={mapProjection.padding + (index * (mapProjection.height - mapProjection.padding * 2)) / 7}
                    y2={mapProjection.padding + (index * (mapProjection.height - mapProjection.padding * 2)) / 7}
                    stroke="rgba(148,163,184,0.14)"
                    strokeWidth="1"
                  />
                ))}
                {Array.from({ length: 12 }).map((_, index) => (
                  <line
                    key={`grid-v-${index}`}
                    y1={mapProjection.padding}
                    y2={mapProjection.height - mapProjection.padding}
                    x1={mapProjection.padding + (index * (mapProjection.width - mapProjection.padding * 2)) / 11}
                    x2={mapProjection.padding + (index * (mapProjection.width - mapProjection.padding * 2)) / 11}
                    stroke="rgba(148,163,184,0.1)"
                    strokeWidth="1"
                  />
                ))}
                {arcConnections.map((item) => (
                  <g key={`${item.ip}-${item.lng}-${item.lat}`}>
                    <path
                      d={item.path}
                      fill="none"
                      stroke={riskStrokeColor(item.riskLevel)}
                      strokeOpacity={0.5}
                      strokeWidth={Math.min(4, 1 + item.count * 0.18)}
                      strokeDasharray="10 10"
                      strokeLinecap="round"
                      style={{
                        animation: `flowDash ${Math.max(1.8, 4.4 - item.count * 0.04)}s linear infinite`,
                      }}
                    />
                    <circle
                      cx={item.source.x}
                      cy={item.source.y}
                      r={Math.min(7, 2 + item.count * 0.14)}
                      fill={riskStrokeColor(item.riskLevel)}
                      fillOpacity={0.85}
                    />
                  </g>
                ))}
                <circle cx={projectedServer.x} cy={projectedServer.y} r="34" fill="url(#server-glow)" />
                <circle cx={projectedServer.x} cy={projectedServer.y} r="7" fill="#22d3ee" />
                <text
                  x={projectedServer.x + 12}
                  y={projectedServer.y - 10}
                  fill="#e2e8f0"
                  fontSize="14"
                  fontWeight="600"
                >
                  {serverLocation.label}
                </text>
              </svg>
            </div>
            <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-full bg-red-500" />
                严重风险
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-full bg-orange-500" />
                高风险
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-full bg-blue-500" />
                中风险
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="size-2 rounded-full bg-emerald-500" />
                低风险
              </span>
            </div>
            <div className="max-h-60 overflow-auto rounded-xl border border-border/60">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>地区</TableHead>
                    <TableHead>坐标</TableHead>
                    <TableHead>访问</TableHead>
                    <TableHead>风险</TableHead>
                    <TableHead>最近时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mapData?.points.slice(0, 10).map((point) => (
                    <TableRow key={`${point.lng}-${point.lat}-${point.province}-${point.city}`}>
                      <TableCell>
                        {point.province ?? "未知"} / {point.city ?? "-"}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {point.lng.toFixed(3)}, {point.lat.toFixed(3)}
                      </TableCell>
                      <TableCell>{point.count}</TableCell>
                      <TableCell>
                        <Badge variant={riskVariant(point.riskLevel)}>{riskLabelMap[point.riskLevel]}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">{formatDateTime(point.lastSeen)}</TableCell>
                    </TableRow>
                  ))}
                  {!mapData?.points.length ? (
                    <TableRow>
                      <TableCell colSpan={5} className="h-20 text-center text-muted-foreground">
                        暂无地域点位数据
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>高危告警时间线</CardTitle>
            <CardDescription>实时日志中高风险与严重风险事件</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {highRiskTimeline.length === 0 ? (
              <p className="text-sm text-muted-foreground">当前筛选条件下暂无高危事件。</p>
            ) : (
              highRiskTimeline.map((item) => (
                <div key={item.id} className="rounded-lg border border-border/60 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Badge variant={riskVariant(item.riskLevel)}>{riskLabelMap[item.riskLevel]}</Badge>
                    <span className="text-xs text-muted-foreground">{formatDateTime(item.createdAt)}</span>
                  </div>
                  <p className="mt-2 text-sm">{item.path ?? "-"}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.maskedIp} · {item.province ?? "未知"} / {item.city ?? "-"}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="border-border/60 xl:col-span-2">
          <CardHeader>
            <CardTitle>风险原因分布（Top 8）</CardTitle>
            <CardDescription>按实时日志 reason 聚合</CardDescription>
          </CardHeader>
          <CardContent className="h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={reasonDistribution} layout="vertical" margin={{ left: 12, right: 12 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} />
                <YAxis dataKey="reason" type="category" width={120} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#0ea5e9" radius={[0, 8, 8, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>省份排行</CardTitle>
            <CardDescription>按访问量降序展示</CardDescription>
          </CardHeader>
          <CardContent className="h-[300px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={overview?.topProvinces ?? []} layout="vertical" margin={{ left: 6, right: 6 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" allowDecimals={false} />
                <YAxis dataKey="province" type="category" width={84} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="total" fill="#3b82f6" name="访问" radius={[0, 8, 8, 0]} />
                <Bar dataKey="blocked" fill="#ef4444" name="拦截" radius={[0, 8, 8, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card className="border-border/60">
        <CardHeader className="space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>实时日志流</CardTitle>
              <CardDescription>支持筛选、复制和事件追踪</CardDescription>
            </div>
            <Badge variant="outline">
              {filteredEvents.length} / {events.length}
            </Badge>
          </div>
          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="event-keyword">关键词</Label>
              <Input
                id="event-keyword"
                placeholder="IP、路径、地区、原因"
                value={eventKeyword}
                onChange={(event) => setEventKeyword(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="event-risk-filter">风险等级</Label>
              <Select value={eventRisk} onValueChange={(value) => setEventRisk(value as EventRiskFilter)}>
                <SelectTrigger id="event-risk-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部风险</SelectItem>
                  <SelectItem value="critical">严重风险</SelectItem>
                  <SelectItem value="high">高风险</SelectItem>
                  <SelectItem value="medium">中风险</SelectItem>
                  <SelectItem value="low">低风险</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="event-status-filter">处理状态</Label>
              <Select value={eventStatus} onValueChange={(value) => setEventStatus(value as EventStatusFilter)}>
                <SelectTrigger id="event-status-filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="blocked">仅拦截</SelectItem>
                  <SelectItem value="allowed">仅放行</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end">
              <Button
                variant="outline"
                className="w-full"
                onClick={() => {
                  setEventKeyword("");
                  setEventRisk("all");
                  setEventStatus("all");
                }}
              >
                <ListFilter className="mr-2 size-4" />
                重置筛选
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-h-[380px] overflow-auto rounded-xl border border-border/60">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>地区</TableHead>
                  <TableHead>路径</TableHead>
                  <TableHead>风险</TableHead>
                  <TableHead>原因</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredEvents.map((item) => (
                  <TableRow
                    key={item.id}
                    className={item.id === selectedEvent?.id ? "bg-muted/60" : undefined}
                    onClick={() => setSelectedEventId(item.id)}
                  >
                    <TableCell className="whitespace-nowrap text-xs">{formatDateTime(item.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{item.maskedIp}</TableCell>
                    <TableCell>
                      {item.province ?? "未知"} / {item.city ?? "-"}
                    </TableCell>
                    <TableCell className="max-w-[320px] truncate text-xs">{item.path ?? "-"}</TableCell>
                    <TableCell>
                      <Badge variant={riskVariant(item.riskLevel)}>{riskLabelMap[item.riskLevel]}</Badge>
                    </TableCell>
                    <TableCell className="max-w-[220px] truncate text-xs">{item.reason ?? "-"}</TableCell>
                    <TableCell>
                      <Badge variant={statusBadgeVariant(item.isBlocked)}>
                        {item.isBlocked ? "拦截" : "放行"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={(event) => {
                            event.stopPropagation();
                            void copyEventDetail(item);
                          }}
                          title="复制事件详情"
                        >
                          <Copy className="size-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={(event) => {
                            event.stopPropagation();
                            fillWhitelistForm(item);
                          }}
                        >
                          白名单
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {!filteredEvents.length ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-20 text-center text-muted-foreground">
                      当前筛选条件下暂无访问事件
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>

          <div className="rounded-xl border border-border/60 bg-muted/30 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">事件追踪详情</p>
              {selectedEvent ? (
                <Badge variant={riskVariant(selectedEvent.riskLevel)}>{riskLabelMap[selectedEvent.riskLevel]}</Badge>
              ) : null}
            </div>
            {!selectedEvent ? (
              <p className="mt-3 text-sm text-muted-foreground">请选择一条日志查看详情。</p>
            ) : (
              <div className="mt-3 grid gap-2 text-sm md:grid-cols-2">
                <p>时间：{formatDateTime(selectedEvent.createdAt)}</p>
                <p>IP：{selectedEvent.maskedIp}</p>
                <p>地区：{selectedEvent.province ?? "未知"} / {selectedEvent.city ?? "-"}</p>
                <p>请求方式：{selectedEvent.method ?? "-"}</p>
                <p className="md:col-span-2">路径：{selectedEvent.path ?? "-"}</p>
                <p className="md:col-span-2">命中原因：{selectedEvent.reason ?? "-"}</p>
                <p>状态：{selectedEvent.isBlocked ? "拦截" : "放行"}</p>
                <p>白名单命中：{selectedEvent.isWhitelisted ? "是" : "否"}</p>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card className="border-border/60">
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>访问策略</CardTitle>
              <CardDescription>策略调整会影响后续访问判断</CardDescription>
            </div>
            <Button size="sm" onClick={() => void savePolicy()} disabled={savingPolicy || !policy}>
              {savingPolicy ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <ShieldAlert className="mr-2 size-4" />
              )}
              保存策略
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
              <Label htmlFor="policy-enabled">策略启用</Label>
              <Switch
                id="policy-enabled"
                checked={policy?.enabled ?? false}
                onCheckedChange={(checked) =>
                  setPolicy((prev) => (prev ? { ...prev, enabled: checked } : prev))
                }
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
              <Label htmlFor="policy-whitelist">白名单放行</Label>
              <Switch
                id="policy-whitelist"
                checked={policy?.config.allowWhitelist ?? false}
                onCheckedChange={(checked) =>
                  setPolicy((prev) =>
                    prev
                      ? { ...prev, config: { ...prev.config, allowWhitelist: checked } }
                      : prev,
                  )
                }
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
              <Label htmlFor="policy-unknown">未知地区拦截</Label>
              <Switch
                id="policy-unknown"
                checked={policy?.config.blockUnknownRegion ?? false}
                onCheckedChange={(checked) =>
                  setPolicy((prev) =>
                    prev
                      ? { ...prev, config: { ...prev.config, blockUnknownRegion: checked } }
                      : prev,
                  )
                }
              />
            </div>
            <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
              <Label htmlFor="policy-admin-bypass">管理员绕过</Label>
              <Switch
                id="policy-admin-bypass"
                checked={policy?.config.adminBypass ?? false}
                onCheckedChange={(checked) =>
                  setPolicy((prev) =>
                    prev
                      ? { ...prev, config: { ...prev.config, adminBypass: checked } }
                      : prev,
                  )
                }
              />
            </div>
            <div className="space-y-2 rounded-lg border border-border/60 p-3">
              <Label htmlFor="policy-provinces">允许省份（逗号分隔）</Label>
              <Input
                id="policy-provinces"
                value={policy?.config.allowProvinces.join(",") ?? ""}
                onChange={(event) =>
                  setPolicy((prev) =>
                    prev
                      ? {
                          ...prev,
                          config: {
                            ...prev.config,
                            allowProvinces: event.target.value
                              .split(",")
                              .map((item) => item.trim())
                              .filter(Boolean),
                          },
                        }
                      : prev,
                  )
                }
              />
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/60">
          <CardHeader>
            <CardTitle>IP 白名单</CardTitle>
            <CardDescription>快速放行可信来源，支持过期时间</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="whitelist-cidr">IP / CIDR</Label>
              <Input
                id="whitelist-cidr"
                placeholder="例如 203.0.113.5 或 203.0.113.0/24"
                value={form.ipCidr}
                onChange={(event) => setForm((prev) => ({ ...prev, ipCidr: event.target.value }))}
              />
              <Label htmlFor="whitelist-remark">备注</Label>
              <Input
                id="whitelist-remark"
                placeholder="广东学校出口、评委 IP..."
                value={form.remark}
                onChange={(event) => setForm((prev) => ({ ...prev, remark: event.target.value }))}
              />
              <Label htmlFor="whitelist-expire">过期时间（可选）</Label>
              <Input
                id="whitelist-expire"
                type="datetime-local"
                value={form.expiresAt}
                onChange={(event) => setForm((prev) => ({ ...prev, expiresAt: event.target.value }))}
              />
              <Button onClick={() => void addWhitelist()} disabled={addingWhitelist}>
                {addingWhitelist ? <Loader2 className="mr-2 size-4 animate-spin" /> : null}
                新增白名单
              </Button>
            </div>
            <div className="max-h-56 overflow-auto rounded-xl border border-border/60">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>CIDR</TableHead>
                    <TableHead>备注</TableHead>
                    <TableHead>过期</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {whitelist.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-mono text-xs">{item.ipCidr}</TableCell>
                      <TableCell>{item.remark ?? "-"}</TableCell>
                      <TableCell className="text-xs">
                        {item.expiresAt ? formatDateTime(item.expiresAt) : "永久"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="icon" onClick={() => void removeWhitelist(item.id)}>
                          <Trash2 className="size-4 text-destructive" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {!whitelist.length ? (
                    <TableRow>
                      <TableCell colSpan={4} className="h-20 text-center text-muted-foreground">
                        暂无白名单配置
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
