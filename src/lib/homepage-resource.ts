export interface HomepageResourceRecord {
  id: string;
  title: string;
  competitionId: string;
  competitionTitle: string;
  competitionSummary: string;
  downloadHref?: string;
}

export function getHomepageResourceTypeLabel(fileName: string) {
  const extension = fileName.split(".").pop()?.toLowerCase();
  if (extension === "pdf") return "PDF 指南";
  if (extension === "doc" || extension === "docx") return "报名文档";
  if (extension === "xls" || extension === "xlsx") return "表格材料";
  if (extension === "ppt" || extension === "pptx") return "演示模板";
  if (["zip", "rar", "7z"].includes(extension ?? "")) return "资料压缩包";
  if (extension === "md") return "说明文档";
  return "赛事资料";
}

export function getHomepageResourceHref(resource: HomepageResourceRecord) {
  return resource.downloadHref ?? `/competitions/${resource.competitionId}`;
}

export function getHomepageResourceActionLabel(resource: HomepageResourceRecord) {
  return resource.downloadHref ? "下载资料" : "查看赛事详情";
}
