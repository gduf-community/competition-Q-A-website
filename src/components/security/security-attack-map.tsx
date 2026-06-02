"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import type { SituationMapPointView } from "@/lib/security/types";
import { Button } from "@/components/ui/button";

const SERVER_COORD: [number, number] = [113.2644, 23.1291];

const mapAssetConfig = {
  china: {
    mapName: "china",
    scriptId: "echarts-china-map-script",
    localUrl: "/vendor/echarts-maps/china.js",
    remoteUrl: "https://cdn.jsdelivr.net/npm/echarts-maps@1.1.0/china.js",
    missingMessage: "中国地图资源加载失败，请补充 public/vendor/echarts-maps/china.js。",
  },
  world: {
    mapName: "world",
    scriptId: "echarts-world-map-script",
    localUrl: "/vendor/echarts-maps/world.js",
    remoteUrl: "https://cdn.jsdelivr.net/npm/echarts-maps@1.1.0/world.js",
    missingMessage: "世界地图资源加载失败，请补充 public/vendor/echarts-maps/world.js。",
  },
} as const;

type MapScope = "guangdong" | "china" | "world";

const scopeLabels: Record<MapScope, string> = {
  guangdong: "广东",
  china: "中国",
  world: "世界",
};

const mapLoadPromises = new Map<string, Promise<void>>();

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

function loadMapScript(
  scriptId: string,
  src: string,
  onLoad: () => void,
  onError: () => void,
) {
  const script = document.createElement("script");
  script.id = scriptId;
  script.src = src;
  script.async = true;
  script.referrerPolicy = "no-referrer";
  script.onload = onLoad;
  script.onerror = onError;
  document.head.appendChild(script);
}

async function ensureMapRegistered(
  echarts: typeof import("echarts"),
  assetKey: keyof typeof mapAssetConfig,
) {
  const asset = mapAssetConfig[assetKey];
  if (echarts.getMap(asset.mapName)) return;

  const cacheKey = asset.mapName;
  const cached = mapLoadPromises.get(cacheKey);
  if (cached) {
    await cached;
    return;
  }

  const promise = new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (!echarts.getMap(asset.mapName)) {
        reject(new Error(asset.missingMessage));
        return;
      }
      resolve();
    };

    const existing = document.getElementById(asset.scriptId) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === "true") {
        finish();
        return;
      }
      existing.addEventListener("load", finish, { once: true });
      existing.addEventListener("error", () => reject(new Error(asset.missingMessage)), {
        once: true,
      });
      return;
    }

    window.echarts = echarts;

    loadMapScript(
      asset.scriptId,
      asset.localUrl,
      () => {
        const localScript = document.getElementById(asset.scriptId) as HTMLScriptElement | null;
        if (localScript) {
          localScript.dataset.loaded = "true";
        }
        finish();
      },
      () => {
        const localScript = document.getElementById(asset.scriptId);
        localScript?.remove();
        loadMapScript(
          asset.scriptId,
          asset.remoteUrl,
          () => {
            const remoteScript = document.getElementById(asset.scriptId) as HTMLScriptElement | null;
            if (remoteScript) {
              remoteScript.dataset.loaded = "true";
            }
            finish();
          },
          () => reject(new Error(asset.missingMessage)),
        );
      },
    );
  }).catch((error) => {
    mapLoadPromises.delete(cacheKey);
    throw error;
  });

  mapLoadPromises.set(cacheKey, promise);
  await promise;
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

function getMapTarget(scope: MapScope): keyof typeof mapAssetConfig {
  return scope === "world" ? "world" : "china";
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

  if (scope === "world") {
    return {
      map: "world",
      roam: true,
      center: [15, 18] as [number, number],
      zoom: 1.08,
      scaleLimit: { min: 0.8, max: 6 },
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
      try {
        setMapReady(false);
        setMapError(null);

        const echarts = await import("echarts");
        await ensureMapRegistered(echarts, getMapTarget(scope));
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

        const geoOption = getGeoOption(scope);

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
                    `风险：${String(data.riskLevel ?? "-")}`,
                    `状态：${data.blocked ? "拦截" : "放行"}`,
                    `最近：${String(data.lastSeen ?? "-")}`,
                  ].join("<br/>");
                }
                if (params.seriesType === "effectScatter") {
                  return [
                    `<div style="font-weight:600;margin-bottom:4px;">${String(data.name ?? "节点")}</div>`,
                    `访问量：${String((data.value as number[] | undefined)?.[2] ?? "-")}`,
                    `风险：${String(data.riskLevel ?? "-")}`,
                    `状态：${data.blocked ? "拦截" : "放行"}`,
                  ].join("<br/>");
                }
                return "服务器节点";
              },
            },
            geo: {
              ...geoOption,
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
                name: "服务器节点",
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
                  position: scope === "world" ? "top" : "right",
                  formatter: "服务器（广州）",
                  color: "#e2e8f0",
                  fontWeight: 600,
                },
                data: [{ name: "服务器（广州）", value: [...SERVER_COORD, 1] }],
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
          setMapError(error instanceof Error ? error.message : "加载地图失败");
          setMapReady(false);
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
      <div ref={chartRef} className="h-full w-full" />
      {!mapReady && !mapError ? (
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
