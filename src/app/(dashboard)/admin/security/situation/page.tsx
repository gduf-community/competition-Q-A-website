"use client";

import { Shield, Waypoints } from "lucide-react";

import { SecuritySituationMapCenter } from "@/components/security/security-situation-map-center";
import { SecuritySituationDashboard } from "@/components/security/security-situation-dashboard";
import { PageHeader } from "@/components/shared/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function AdminSecuritySituationPage() {
  return (
    <div className="space-y-6 px-4 lg:px-6">
      <PageHeader
        eyebrow="安全中心"
        title="态势感知"
        description="拆分地图指挥视图与综合态势视图，既能单独值守访问地图，也能查看东八区事件流、风险分布和访问策略。"
      />

      <Tabs defaultValue="map" className="gap-4">
        <TabsList className="h-auto flex-wrap gap-2 rounded-2xl border border-border/60 bg-muted/50 p-2">
          <TabsTrigger value="map" className="min-w-[140px] gap-2 rounded-xl px-4 py-2">
            <Waypoints className="size-4" />
            地图指挥
          </TabsTrigger>
          <TabsTrigger value="overview" className="min-w-[140px] gap-2 rounded-xl px-4 py-2">
            <Shield className="size-4" />
            综合态势
          </TabsTrigger>
        </TabsList>

        <TabsContent value="map">
          <SecuritySituationMapCenter />
        </TabsContent>

        <TabsContent value="overview">
          <SecuritySituationDashboard showMapSection={false} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
