"use client";

import { PageHeader } from "@/components/shared/page-header";
import { SecurityActionTable } from "@/components/security/security-action-table";

export default function AdminSecurityActionsPage() {
  return (
    <div className="space-y-6 px-4 lg:px-6">
      <PageHeader
        eyebrow="安全中心"
        title="动作执行"
        description="管理员手动创建、执行与回滚处置动作，形成完整审计链路。"
      />
      <SecurityActionTable />
    </div>
  );
}
