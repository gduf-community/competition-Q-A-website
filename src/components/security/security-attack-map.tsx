"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import type { SituationMapPointView } from "@/lib/security/types";

const LOCAL_CHINA_MAP_SCRIPT_URL = "/vendor/echarts-maps/china.js";
const REMOTE_CHINA_MAP_SCRIPT_URL = "https://cdn.jsdelivr.net/npm/echarts-maps@1.1.0/china.js";
const CHINA_MAP_SCRIPT_ID = "echarts-china-map-script";
const SERVER_COORD: [number, number] = [113.2644, 23.1291];

let chinaMapReadyPromise: Promise<void> | null = null;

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

function loadMapScript(src: string, onLoad: () => void, onError: () => void) {
  const script = document.createElement("script");
  script.id = CHINA_MAP_SCRIPT_ID;
  script.src = src;
  script.async = true;
  script.referrerPolicy = "no-referrer";
  script.onload = onLoad;
  script.onerror = onError;
  document.head.appendChild(script);
}

async function ensureChinaMapRegistered(echarts: typeof import("echarts")) {
  if (echarts.getMap("china")) return;

  if (!chinaMapReadyPromise) {
    chinaMapReadyPromise = new Promise<void>((resolve, reject) => {
      const finish = () => {
        if (!echarts.getMap("china")) {
          reject(new Error("中国地图数据注册失败"));
          return;
        }
        resolve();
      };

      const existing = document.getElementById(CHINA_MAP_SCRIPT_ID) as HTMLScriptElement | null;
      if (existing) {
        if (existing.dataset.loaded === "true") {
          finish();
          return;
        }
        existing.addEventListener("load", finish, { once: true });
        existing.addEventListener("error", () => reject(new Error("加载中国地图脚本失败")), {
          once: true,
        });
        return;
      }

      window.echarts = echarts;

      loadMapScript(
        LOCAL_CHINA_MAP_SCRIPT_URL,
        () => {
          const localScript = document.getElementById(CHINA_MAP_SCRIPT_ID) as HTMLScriptElement | null;
          if (localScript) {
            localScript.dataset.loaded = "true";
          }
          finish();
        },
        () => {
          const localScript = document.getElementById(CHINA_MAP_SCRIPT_ID);
          localScript?.remove();
          loadMapScript(
            REMOTE_CHINA_MAP_SCRIPT_URL,
            () => {
              const remoteScript = document.getElementById(CHINA_MAP_SCRIPT_ID) as HTMLScriptElement | null;
              if (remoteScript) {
                remoteScript.dataset.loaded = "true";
              }
              finish();
            },
            () =>
              reject(
                new Error(
                  "地图资源加载失败，请下载 public/vendor/echarts-maps/china.js 后重新部署。",
                ),
              ),
          );
        },
      );
    }).catch((error) => {
      chinaMapReadyPromise = null;
      throw error;
    });
  }

  await chinaMapReadyPromise;
}

interface SecurityAttackMapProps {
  points: SituationMapPointView[];
}

export function SecurityAttackMap({ points }: SecurityAttackMapProps) {
  const chartRef = useRef<HTMLDivElement | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    let resizeHandler: (() => void) | null = null;
    let chart: import("echarts").ECharts | null = null;

    const run = async () => {
      try {
        const echarts = await import("echarts");
        await ensureChinaMapRegistered(echarts);
        if (disposed || !chartRef.current) return;

        chart = echarts.getInstanceByDom(chartRef.current) ?? echarts.init(chartRef.current);

        const linesData = points.slice(0, 120).map((point) => ({
          name: `${point.province ?? "未知"} / ${point.city ?? "-"}`,
          value: point.count,
          riskLevel: point.riskLevel,
          blocked: point.blocked,
          lastSeen: point.lastSeen,
          coords: [
            [point.lng, point.lat],
            SERVER_COORD,
          ],
        }));

        const sourceScatterData = points.slice(0, 120).map((point) => ({
          name: `${point.province ?? "未知"} / ${point.city ?? "-"}`,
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
              map: "china",
              roam: true,
              zoom: 1.1,
              scaleLimit: { min: 1, max: 5 },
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
                  position: "right",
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
        setMapError(null);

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
  }, [points]);

  return (
    <div className="relative h-[320px] overflow-hidden rounded-xl border border-border/60 bg-slate-950/[0.08]">
      <div ref={chartRef} className="h-full w-full" />
      {!mapReady && !mapError ? (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          地图加载中...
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
