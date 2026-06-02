"use client";

import { PageHeader } from "@/components/shared/page-header";
import { SecuritySituationDashboard } from "@/components/security/security-situation-dashboard";

export default function AdminSecuritySituationPage() {
  return (
    <div className="space-y-6 px-4 lg:px-6">
      <PageHeader
        eyebrow="安全中心"
        title="态势感知"
        description="实时观察访问来源、东八区时间事件流、地域策略命中与拦截趋势，联动白名单与访问策略。"
      />
      <SecuritySituationDashboard />
    </div>
  );
}
