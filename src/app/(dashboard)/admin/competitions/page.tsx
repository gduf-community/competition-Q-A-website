"use client";
import { useCompetitionManagement } from "@/components/admin/use-competition-management";
import { type ColumnDef } from "@tanstack/react-table";
import { AdminDataTable } from "@/components/admin/admin-data-table";
import { CompetitionEditor } from "@/components/admin/competition-editor";
import { CompetitionStatusBadge } from "@/components/competitions/competition-status-badge";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { useI18nText } from "@/lib/i18n/client";
import { formatRegistrationWindow } from "@/lib/competition-date";
import type { Competition, CompetitionCtaType, CompetitionRecognition } from "@/lib/types";
const ctaTypeLabel: Record<CompetitionCtaType, string> = {
  internal_only: "仅校内报名", official_plus_profile: "官网 + 校内资料", official_only: "仅官网报名",
};
export default function AdminCompetitionsPage() {
  const { tt } = useI18nText();
  const { resource, editing, showForm, editorKey, busy, detailLoading, startCreate, startEdit, cancelDetail, cancelForm, saveCompetition, handleDelete } = useCompetitionManagement();
  const columns: ColumnDef<Competition>[] = [
    {
      accessorKey: "title",
      header: "比赛标题",
      cell: ({ row }) => (
        <div className="space-y-1">
          <div className="font-medium">{row.original.title}</div>
          <div className="text-xs text-muted-foreground">
            {row.original.competitionYear} 年 · {row.original.category}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "recognition",
      header: "认可标签",
      cell: ({ row }) => {
        const recognitionLabelMap: Record<CompetitionRecognition, string> = {
          school_listed: "校内名单",
          national_listed: "全国名单",
          school_and_national: "校内名单+全国名单",
          unlisted: "名单外",
        };
        return recognitionLabelMap[row.original.recognition];
      },
    },
    {
      accessorKey: "status",
      header: "状态",
      cell: ({ row }) => <CompetitionStatusBadge status={row.original.status} />,
    },
    {
      id: "registrationWindow",
      header: "报名时间",
      cell: ({ row }) => formatRegistrationWindow(row.original),
    },
    {
      id: "maxTeamSize",
      header: "队伍上限",
      cell: ({ row }) =>
        row.original.registrationMode === "team"
          ? `${row.original.maxTeamSize ?? 5} 人`
          : "-",
    },
    {
      id: "entry",
      header: "报名入口",
      cell: ({ row }) => (
        <div className="space-y-1 text-xs text-muted-foreground">
          <div>{ctaTypeLabel[row.original.ctaType]}</div>
          {row.original.officialUrl ? <div>官网链接已配置</div> : null}
          {row.original.wechatArticleUrl ? <div>推文链接已配置</div> : null}
        </div>
      ),
    },
    {
      accessorKey: "department",
      header: "主办院系",
    },
    {
      id: "actions",
      header: "操作",
      cell: ({ row }) => (
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => startEdit(row.original)}>
            编辑
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => handleDelete(row.original)}>
            删除
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="px-4 lg:px-6"><div className="space-y-8">
      <PageHeader eyebrow="比赛管理" title="竞赛管理" description="创建与编辑比赛：标题、时间、赛程、FAQ、附件等全字段管理。"
        actions={<Button onClick={startCreate} disabled={busy}>新建比赛</Button>} />
      {detailLoading ? <div role="status">正在加载比赛详情… <Button variant="ghost" onClick={cancelDetail}>取消</Button></div> : null}
      {showForm ? <CompetitionEditor key={editorKey} competition={editing} submitting={busy} onSave={saveCompetition} onCancel={cancelForm} /> : null}
      <AdminDataTable data={resource.data ?? []} columns={columns} getRowId={item => item.id}
        searchPlaceholder={tt("按比赛标题、分类或院系搜索")} emptyLabel={tt("暂无比赛记录")}
        loading={resource.loading} error={resource.error} onRetry={resource.reload} />
    </div></div>
  );
}
