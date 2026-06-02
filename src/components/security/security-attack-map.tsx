"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  getSituationRiskLevelLabel,
} from "@/lib/security/security-display";
import {
  getFriendlyUiMessage,
  reportSecurityUiIssue,
} from "@/lib/security/security-ui-monitor";
import type { SituationMapPointView } from "@/lib/security/types";

const SERVER_COORD: [number, number] = [113.2644, 23.1291];
const WORLD_VIEWBOX = { width: 1000, height: 520 };

const CHINA_MAP_ASSET = {
  mapName: "china",
  scriptId: "echarts-china-map-script",
  localUrl: "/vendor/echarts-maps/china.js",
  missingMessage: "本地中国地图资源缺失，请检查 public/vendor/echarts-maps/china.js。",
} as const;

const OFFLINE_WORLD_LANDMASSES = [
  "M104 140 146 118 196 110 238 124 258 150 248 182 220 200 222 236 192 266 168 246 156 220 122 208 92 180Z",
  "M230 286 254 302 274 336 260 374 240 418 214 392 220 344Z",
  "M388 120 428 106 462 118 474 144 464 178 428 190 392 176 372 146Z",
  "M464 118 520 102 598 100 664 116 734 130 804 144 850 172 848 210 784 214 724 198 660 208 620 234 580 234 542 216 502 200 484 168Z",
  "M610 258 646 252 684 272 710 312 690 356 658 380 622 350 596 304Z",
  "M810 326 852 332 890 356 904 396 880 426 834 424 800 394 794 352Z",
];

type MapScope = "guangdong" | "china" | "world";

const scopeLabels: Record<MapScope, string> = {
  guangdong: "广东",
  china: "中国",
  world: "世界",
};

declare global {
  interface Window {
    echarts?: unknown;
  }
}

function riskColor(level: SituationMapPointView["riskLevel"]) {
  if (level === "critical") return "#ef4444";
  if (level === "high") return "#f97316";
  if (level === "medium") return "#3b82f6";
  return "#22c55e";
}

function loadMapScript(scriptId: string, src: string, onLoad: () => void, onError: () => void) {
  const script = document.createElement("script");
  script.id = scriptId;
  script.src = src;
  script.async = true;
  script.referrerPolicy = "no-referrer";
  script.onload = onLoad;
  script.onerror = onError;
  document.head.appendChild(script);
}

async function ensureChinaMapRegistered(echarts: typeof import("echarts")) {
  if (echarts.getMap(CHINA_MAP_ASSET.mapName)) return;

  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (!echarts.getMap(CHINA_MAP_ASSET.mapName)) {
        reject(new Error(CHINA_MAP_ASSET.missingMessage));
        return;
      }
      resolve();
    };

    const existing = document.getElementById(CHINA_MAP_ASSET.scriptId) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === "true") {
        finish();
        return;
      }
      existing.addEventListener("load", finish, { once: true });
      existing.addEventListener("error", () => reject(new Error(CHINA_MAP_ASSET.missingMessage)), {
        once: true,
      });
      return;
    }

    window.echarts = echarts;
    loadMapScript(
      CHINA_MAP_ASSET.scriptId,
      CHINA_MAP_ASSET.localUrl,
      () => {
        const localScript = document.getElementById(CHINA_MAP_ASSET.scriptId) as HTMLScriptElement | null;
        if (localScript) {
          localScript.dataset.loaded = "true";
        }
        finish();
      },
      () => reject(new Error(CHINA_MAP_ASSET.missingMessage)),
    );
  });
}

function isChinaPoint(point: SituationMapPointView) {
  if (point.country?.includes("中国")) return true;
  return Boolean(point.province);
}

function isGuangdongPoint(point: SituationMapPointView) {
  return point.province?.includes("广东") ?? false;
}

function formatPointLabel(point: SituationMapPointView) {
  if (point.city && point.province) {
    return `${point.province} / ${point.city}`;
  }
  if (point.province) return point.province;
  if (point.country) return point.country;
  return "未知来源";
}

function getScopePoints(points: SituationMapPointView[], scope: MapScope) {
  if (scope === "guangdong") {
    return points.filter(isGuangdongPoint);
  }
  if (scope === "china") {
    return points.filter(isChinaPoint);
  }
  return points;
}

function getGeoOption(scope: MapScope) {
  if (scope === "guangdong") {
    return {
      map: "china",
      roam: true,
      center: [113.3, 23.2] as [number, number],
      zoom: 4.6,
      scaleLimit: { min: 3.2, max: 12 },
    };
  }

  return {
    map: "china",
    roam: true,
    center: [104, 35] as [number, number],
    zoom: 1.12,
    scaleLimit: { min: 1, max: 5 },
  };
}

function projectWorldPoint(lng: number, lat: number) {
  const x = ((lng + 180) / 360) * WORLD_VIEWBOX.width;
  const y = ((90 - lat) / 180) * WORLD_VIEWBOX.height;
  return { x, y };
}

function formatEastEightDateTime(value: string) {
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

function WorldOfflineMap({ points }: { points: SituationMapPointView[] }) {
  const serverPoint = projectWorldPoint(SERVER_COORD[0], SERVER_COORD[1]);
  const topPoints = points.slice(0, 6);

  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.22),_transparent_45%),linear-gradient(180deg,_rgba(15,23,42,0.96),_rgba(2,6,23,0.98))]">
      <svg viewBox={`0 0 ${WORLD_VIEWBOX.width} ${WORLD_VIEWBOX.height}`} className="h-full w-full">
        <defs>
          <linearGradient id="world-grid" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="rgba(14,165,233,0.12)" />
            <stop offset="100%" stopColor="rgba(14,165,233,0.02)" />
          </linearGradient>
        </defs>

        <rect width={WORLD_VIEWBOX.width} height={WORLD_VIEWBOX.height} fill="url(#world-grid)" />

        {[80, 160, 240, 320, 400].map((y) => (
          <line
            key={`h-${y}`}
            x1="0"
            y1={y}
            x2={WORLD_VIEWBOX.width}
            y2={y}
            stroke="rgba(148,163,184,0.08)"
            strokeWidth="1"
          />
        ))}
        {[125, 250, 375, 500, 625, 750, 875].map((x) => (
          <line
            key={`v-${x}`}
            x1={x}
            y1="0"
            x2={x}
            y2={WORLD_VIEWBOX.height}
            stroke="rgba(148,163,184,0.08)"
            strokeWidth="1"
          />
        ))}

        {OFFLINE_WORLD_LANDMASSES.map((path, index) => (
          <path
            key={path}
            d={path}
            fill={index % 2 === 0 ? "rgba(22,78,99,0.72)" : "rgba(8,47,73,0.82)"}
            stroke="rgba(125,211,252,0.18)"
            strokeWidth="1.5"
          />
        ))}

        {points.slice(0, 160).map((point) => {
          const source = projectWorldPoint(point.lng, point.lat);
          const color = riskColor(point.riskLevel);
          const radius = Math.max(5, Math.min(16, 4 + point.count * 0.35));
          return (
            <g key={`${point.lng}-${point.lat}-${point.lastSeen}`}>
              <line
                x1={source.x}
                y1={source.y}
                x2={serverPoint.x}
                y2={serverPoint.y}
                stroke={color}
                strokeOpacity="0.35"
                strokeWidth="1.2"
              />
              <circle cx={source.x} cy={source.y} r={radius} fill={color} fillOpacity="0.18" />
              <circle cx={source.x} cy={source.y} r={Math.max(2.5, radius * 0.45)} fill={color}>
                <title>
                  {`${formatPointLabel(point)}｜访问 ${point.count}｜${getSituationRiskLevelLabel(point.riskLevel)}｜${point.blocked ? "已拦截" : "已放行"}｜最近 ${formatEastEightDateTime(point.lastSeen)}`}
                </title>
              </circle>
            </g>
          );
        })}

        <circle cx={serverPoint.x} cy={serverPoint.y} r="18" fill="rgba(34,211,238,0.2)" />
        <circle cx={serverPoint.x} cy={serverPoint.y} r="8" fill="#22d3ee" />
        <text
          x={serverPoint.x + 14}
          y={serverPoint.y - 12}
          fill="#e2e8f0"
          fontSize="18"
          fontWeight="700"
        >
          广州服务节点
        </text>
      </svg>

      <div className="pointer-events-none absolute left-4 top-4 rounded-2xl border border-white/10 bg-slate-950/70 px-3 py-2 text-xs text-slate-200 backdrop-blur">
        世界视角使用内置离线示意地图，无需外网资源。
      </div>

      <div className="absolute bottom-4 right-4 w-[240px] rounded-2xl border border-white/10 bg-slate-950/72 p-3 text-xs text-slate-200 backdrop-blur">
        <div className="mb-2 font-medium">高频来源前 6 项</div>
        <div className="space-y-2">
          {topPoints.length === 0 ? (
            <div className="text-slate-400">当前没有世界来源点位。</div>
          ) : (
            topPoints.map((point) => (
              <div key={`${point.lng}-${point.lat}-${point.count}`} className="flex items-center justify-between gap-2">
                <span className="truncate">{formatPointLabel(point)}</span>
                <span className="shrink-0 text-slate-400">{point.count}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

interface SecurityAttackMapProps {
  points: SituationMapPointView[];
}

export function SecurityAttackMap({ points }: SecurityAttackMapProps) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const [scope, setScope] = useState<MapScope>("china");
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  const visiblePoints = useMemo(() => getScopePoints(points, scope), [points, scope]);

  useEffect(() => {
    let disposed = false;
    let resizeHandler: (() => void) | null = null;
    let chart: import("echarts").ECharts | null = null;

    const run = async () => {
      if (scope === "world") {
        setMapReady(true);
        setMapError(null);
        return;
      }

      try {
        setMapReady(false);
        setMapError(null);

        const echarts = await import("echarts");
        await ensureChinaMapRegistered(echarts);
        if (disposed || !chartRef.current) return;

        chart = echarts.getInstanceByDom(chartRef.current) ?? echarts.init(chartRef.current);

        const linesData = visiblePoints.slice(0, 160).map((point) => ({
          name: formatPointLabel(point),
          value: point.count,
          riskLevel: point.riskLevel,
          blocked: point.blocked,
          lastSeen: point.lastSeen,
          coords: [
            [point.lng, point.lat],
            SERVER_COORD,
          ],
        }));

        const sourceScatterData = visiblePoints.slice(0, 160).map((point) => ({
          name: formatPointLabel(point),
          value: [point.lng, point.lat, point.count],
          riskLevel: point.riskLevel,
          blocked: point.blocked,
          lastSeen: point.lastSeen,
        }));

        chart.setOption(
          {
            backgroundColor: "transparent",
            tooltip: {
              trigger: "item",
              backgroundColor: "rgba(15,23,42,0.92)",
              borderColor: "rgba(148,163,184,0.35)",
              textStyle: {
                color: "#e2e8f0",
              },
              formatter: (params: { seriesType?: string; data?: Record<string, unknown> }) => {
                const data = params.data ?? {};
                if (params.seriesType === "lines") {
                  return [
                    `<div style="font-weight:600;margin-bottom:4px;">${String(data.name ?? "未知来源")}</div>`,
                    `访问量：${String(data.value ?? 0)}`,
                    `风险等级：${getSituationRiskLevelLabel(String(data.riskLevel ?? "low"))}`,
                    `处理状态：${data.blocked ? "已拦截" : "已放行"}`,
                    `最近时间：${data.lastSeen ? formatEastEightDateTime(String(data.lastSeen)) : "-"}`,
                  ].join("<br/>");
                }
                if (params.seriesType === "effectScatter") {
                  return [
                    `<div style="font-weight:600;margin-bottom:4px;">${String(data.name ?? "节点")}</div>`,
                    `访问量：${String((data.value as number[] | undefined)?.[2] ?? "-")}`,
                    `风险等级：${getSituationRiskLevelLabel(String(data.riskLevel ?? "low"))}`,
                    `处理状态：${data.blocked ? "已拦截" : "已放行"}`,
                  ].join("<br/>");
                }
                return "广州服务节点";
              },
            },
            geo: {
              ...getGeoOption(scope),
              itemStyle: {
                areaColor: "#0b1220",
                borderColor: "#1d4a65",
                borderWidth: 1,
              },
              emphasis: {
                itemStyle: {
                  areaColor: "#13344a",
                },
                label: {
                  color: "#e2e8f0",
                },
              },
            },
            series: [
              {
                name: "访问飞线",
                type: "lines",
                coordinateSystem: "geo",
                zlevel: 2,
                effect: {
                  show: true,
                  period: 5,
                  trailLength: 0.15,
                  symbol: "arrow",
                  symbolSize: 6,
                },
                lineStyle: {
                  width: 1.2,
                  opacity: 0.5,
                  curveness: 0.28,
                  color: (params: { data?: { riskLevel?: SituationMapPointView["riskLevel"] } }) =>
                    riskColor(params.data?.riskLevel ?? "low"),
                },
                data: linesData,
              },
              {
                name: "来源节点",
                type: "effectScatter",
                coordinateSystem: "geo",
                zlevel: 3,
                rippleEffect: {
                  scale: 3.2,
                  brushType: "stroke",
                },
                symbolSize: (value: number[]) => Math.max(6, Math.min(18, 4 + value[2] * 0.3)),
                itemStyle: {
                  color: (params: { data?: { riskLevel?: SituationMapPointView["riskLevel"] } }) =>
                    riskColor(params.data?.riskLevel ?? "low"),
                  shadowBlur: 10,
                  shadowColor: "rgba(56,189,248,0.45)",
                },
                data: sourceScatterData,
              },
              {
                name: "广州服务节点",
                type: "effectScatter",
                coordinateSystem: "geo",
                zlevel: 4,
                rippleEffect: {
                  scale: 4,
                  brushType: "stroke",
                },
                symbolSize: 14,
                itemStyle: {
                  color: "#22d3ee",
                },
                label: {
                  show: true,
                  position: "right",
                  formatter: "广州服务节点",
                  color: "#e2e8f0",
                  fontWeight: 600,
                },
                data: [{ name: "广州服务节点", value: [...SERVER_COORD, 1] }],
              },
            ],
          },
          true,
        );

        setMapReady(true);
        resizeHandler = () => chart?.resize();
        window.addEventListener("resize", resizeHandler);
      } catch (error) {
        if (!disposed) {
          const detail = error instanceof Error ? error.message : "unknown";
          setMapError(getFriendlyUiMessage("加载离线地图"));
          setMapReady(false);
          void reportSecurityUiIssue({
            eventType: "security.ui.load_failed",
            summary: "安全地图加载失败",
            metadata: {
              module: "security_attack_map",
              scope,
              detail,
            },
          });
        }
      }
    };

    void run();

    return () => {
      disposed = true;
      if (resizeHandler) {
        window.removeEventListener("resize", resizeHandler);
      }
      chart?.dispose();
    };
  }, [scope, visiblePoints]);

  return (
    <div className="relative h-[360px] overflow-hidden rounded-xl border border-border/60 bg-slate-950/[0.08]">
      <div className="absolute inset-x-3 top-3 z-10 flex items-center justify-between gap-2">
        <div className="rounded-full border border-white/10 bg-slate-950/70 px-3 py-1.5 text-xs text-slate-200 backdrop-blur">
          当前视角：{scopeLabels[scope]} · 点位 {visiblePoints.length}
        </div>
        <div className="flex rounded-full border border-white/10 bg-slate-950/70 p-1 backdrop-blur">
          {(Object.keys(scopeLabels) as MapScope[]).map((item) => (
            <Button
              key={item}
              type="button"
              size="sm"
              variant={scope === item ? "secondary" : "ghost"}
              className="h-8 rounded-full px-3 text-xs"
              onClick={() => setScope(item)}
            >
              {scopeLabels[item]}
            </Button>
          ))}
        </div>
      </div>

      {scope === "world" ? (
        <WorldOfflineMap points={visiblePoints} />
      ) : (
        <div ref={chartRef} className="h-full w-full" />
      )}

      {scope !== "world" && !mapReady && !mapError ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          地图加载中...
        </div>
      ) : null}

      {mapReady && visiblePoints.length === 0 ? (
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted-foreground">
          当前视角下暂无可展示的地理点位。
        </div>
      ) : null}

      {mapError ? (
        <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {mapError}
        </div>
      ) : null}
    </div>
  );
}
