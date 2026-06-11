"use client";

import { useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { ImageIcon, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { fetchWithCsrf } from "@/lib/security/csrf-client";
import type { MyAwardRow } from "@/server/repositories/award-showcase-repository";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const statusConfig: Record<
  string,
  {
    label: string;
    variant: "default" | "secondary" | "outline" | "destructive";
  }
> = {
  pending: { label: "待审核", variant: "default" },
  approved: { label: "已通过", variant: "outline" },
  rejected: { label: "已驳回", variant: "destructive" },
};

interface MyAwardListProps {
  awards: MyAwardRow[];
}

export function MyAwardList({ awards }: MyAwardListProps) {
  const router = useRouter();
  const [showUpload, setShowUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [formData, setFormData] = useState({
    competitionId: "",
    competitionTitle: "",
    awardLevel: "",
  });

  async function handleUpload() {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      toast.error("请选择奖状图片");
      return;
    }
    if (!formData.competitionId || !formData.competitionTitle) {
      toast.error("请填写比赛信息");
      return;
    }

    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      body.append("competitionId", formData.competitionId);
      body.append("competitionTitle", formData.competitionTitle);
      if (formData.awardLevel) {
        body.append("awardLevel", formData.awardLevel);
      }

      const res = await fetch("/api/me/award-certificates", {
        method: "POST",
        body,
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "上传失败" }));
        throw new Error(err.message);
      }

      toast.success("奖状已上传，等待管理员审核");
      setShowUpload(false);
      setFormData({ competitionId: "", competitionTitle: "", awardLevel: "" });
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "上传失败");
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id);
    try {
      const res = await fetchWithCsrf(`/api/me/award-certificates/${id}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "撤销失败" }));
        throw new Error(err.message);
      }

      toast.success("奖状记录已撤销");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "撤销失败");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">共 {awards.length} 份奖状</p>
        <Button size="sm" onClick={() => setShowUpload(true)}>
          <Plus className="mr-1 size-4" />
          上传奖状
        </Button>
      </div>

      {awards.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 p-8 text-center">
            <ImageIcon className="size-10 text-muted-foreground/40" />
            <p className="text-sm font-medium">暂无奖状</p>
            <p className="text-xs text-muted-foreground">
              报名审核通过后，可在这里上传获奖证书。
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {awards.map((award) => {
            const config = statusConfig[award.status] ?? statusConfig.pending;
            const isDeleting = deletingId === award.id;
            return (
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
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium">
                      {award.competitionTitle}
                    </span>
                    <Badge variant={config.variant}>{config.label}</Badge>
                  </div>
                  {award.awardLevel && (
                    <p className="text-xs text-primary">{award.awardLevel}</p>
                  )}
                  {award.reviewComment && (
                    <p className="text-xs text-slate-500">
                      审核备注：{award.reviewComment}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {new Date(award.createdAt).toLocaleDateString("zh-CN")}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={isDeleting}
                    onClick={() => void handleDelete(award.id)}
                  >
                    <Trash2 className="mr-1 size-3.5" />
                    {isDeleting ? "撤销中..." : "撤销奖状"}
                  </Button>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={showUpload} onOpenChange={setShowUpload}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>上传奖状</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="award-competition-title">比赛名称</Label>
              <Input
                id="award-competition-title"
                value={formData.competitionTitle}
                onChange={(e) =>
                  setFormData((d) => ({ ...d, competitionTitle: e.target.value }))
                }
                placeholder="如：2026 全国大学生数学建模竞赛"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="award-competition-id">比赛 ID</Label>
              <Input
                id="award-competition-id"
                value={formData.competitionId}
                onChange={(e) =>
                  setFormData((d) => ({ ...d, competitionId: e.target.value }))
                }
                placeholder="比赛唯一标识"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="award-level">获奖等级（选填）</Label>
              <Input
                id="award-level"
                value={formData.awardLevel}
                onChange={(e) =>
                  setFormData((d) => ({ ...d, awardLevel: e.target.value }))
                }
                placeholder="如：国家级一等奖"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="award-file">奖状图片（PNG/JPG，≤5MB）</Label>
              <Input
                id="award-file"
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/jpg"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowUpload(false)}
              disabled={uploading}
            >
              取消
            </Button>
            <Button onClick={handleUpload} disabled={uploading}>
              {uploading ? "上传中..." : "提交"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
