"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { toast } from "sonner";

import { AwardReviewDialog } from "@/components/admin/award-review-dialog";
import { PageHeader } from "@/components/shared/page-header";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

interface AwardCertificate {
  id: string;
  userId: string;
  userName: string;
  userImage: string | null;
  competitionId: string;
  competitionTitle: string;
  awardLevel: string | null;
  imageUrl: string;
  status: string;
  reviewComment: string | null;
  createdAt: string;
}

const statusLabels: Record<string, string> = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已驳回",
  all: "全部",
};

const statusVariants: Record<
  string,
  "default" | "secondary" | "outline" | "destructive"
> = {
  pending: "default",
  approved: "outline",
  rejected: "destructive",
};

const statusOptions = [
  { value: "pending", label: "待审核" },
  { value: "approved", label: "已通过" },
  { value: "rejected", label: "已驳回" },
  { value: "all", label: "全部" },
];

export default function AdminAwardReviewsPage() {
  const [awards, setAwards] = useState<AwardCertificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("pending");
  const [reviewTarget, setReviewTarget] = useState<AwardCertificate | null>(
    null,
  );

  async function fetchAwards(status: string): Promise<AwardCertificate[]> {
    const params = status !== "all" ? `?status=${status}` : "";
    const res = await fetch(`/api/admin/award-certificates${params}`);
    if (!res.ok) throw new Error("获取奖状列表失败");
    const { data } = (await res.json()) as { data?: AwardCertificate[] };
    return data ?? [];
  }

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      try {
        const data = await fetchAwards(statusFilter);
        if (!cancelled) setAwards(data);
      } catch {
        if (!cancelled) toast.error("获取奖状列表失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [statusFilter]);

  function handleStatusFilterChange(value: string) {
    if (value === statusFilter) return;
    setLoading(true);
    setStatusFilter(value);
  }

  async function handleReview(action: "approve" | "reject", comment: string) {
    if (!reviewTarget) return;
    try {
      const res = await fetch(
        `/api/admin/award-certificates/${reviewTarget.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, comment: comment || undefined }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "操作失败" }));
        throw new Error(err.message);
      }
      toast.success(action === "approve" ? "已通过" : "已驳回");
      setReviewTarget(null);
      setLoading(true);
      try {
        const data = await fetchAwards(statusFilter);
        setAwards(data);
      } catch {
        toast.error("刷新列表失败");
      } finally {
        setLoading(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  }

  return (
    <div className="px-4 lg:px-6">
      <div className="space-y-8">
        <PageHeader
          eyebrow="奖状审核"
          title="奖状审核"
          description="审核学生上传的获奖证书，并同时查看其填写的比赛与获奖信息。"
        />

        <div className="flex flex-wrap items-center gap-2">
          {statusOptions.map((option) => (
            <Button
              key={option.value}
              type="button"
              size="sm"
              variant={statusFilter === option.value ? "default" : "outline"}
              onClick={() => handleStatusFilterChange(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>

        {loading ? (
          <p className="text-sm text-muted-foreground">加载中...</p>
        ) : awards.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              暂无奖状
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {awards.map((award) => (
              <Card key={award.id} className="overflow-hidden">
                <div className="relative aspect-[4/3]">
                  <Image
                    src={award.imageUrl}
                    alt={award.competitionTitle}
                    fill
                    className="object-cover"
                    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                  />
                </div>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">
                      {award.competitionTitle}
                    </span>
                    <Badge variant={statusVariants[award.status] ?? "secondary"}>
                      {statusLabels[award.status] ?? award.status}
                    </Badge>
                  </div>
                  <div className="space-y-1 text-xs text-slate-600">
                    <p>比赛 ID：{award.competitionId}</p>
                    {award.awardLevel ? <p>获奖等级：{award.awardLevel}</p> : null}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Avatar className="size-5 border border-border/70">
                      <AvatarImage
                        src={award.userImage ?? undefined}
                        alt={award.userName}
                      />
                      <AvatarFallback className="text-[9px]">
                        {award.userName.charAt(0)}
                      </AvatarFallback>
                    </Avatar>
                    <span>{award.userName}</span>
                    <span className="ml-auto">
                      {new Date(award.createdAt).toLocaleDateString("zh-CN")}
                    </span>
                  </div>
                  {award.reviewComment ? (
                    <p className="line-clamp-2 text-xs text-slate-500">
                      审核备注：{award.reviewComment}
                    </p>
                  ) : null}
                  {award.status === "pending" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full"
                      onClick={() => setReviewTarget(award)}
                    >
                      审核
                    </Button>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <AwardReviewDialog
          key={reviewTarget?.id ?? "empty"}
          open={!!reviewTarget}
          onOpenChange={(open) => {
            if (!open) setReviewTarget(null);
          }}
          awardTitle={reviewTarget?.competitionTitle ?? ""}
          awardLevel={reviewTarget?.awardLevel}
          applicantName={reviewTarget?.userName ?? ""}
          imageUrl={reviewTarget?.imageUrl ?? ""}
          onAction={handleReview}
        />
      </div>
    </div>
  );
}
