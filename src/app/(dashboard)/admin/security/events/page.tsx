"use client";

import { PageHeader } from "@/components/shared/page-header";
import { SecurityEventTable } from "@/components/security/security-event-table";

export default function AdminSecurityEventsPage() {
  return (
    <div className="space-y-6 px-4 lg:px-6">
      <PageHeader
        eyebrow="安全中心"
        title="事件列表"
        description="展示服务端安全日志与客户端安全探针事件。"
      />
      <SecurityEventTable />
    </div>
  );
}
