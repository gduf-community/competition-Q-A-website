"use client";

import { useEffect, useState } from "react";
import { Plus, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
  HallOfFameEditDialog,
  type HallOfFameFormData,
} from "@/components/admin/hall-of-fame-edit-dialog";
import { PageHeader } from "@/components/shared/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

interface HallOfFameEntry {
  id: string;
  userId: string;
  userName: string;
  college: string | null;
  tag: string;
  bio: string;
  adminBio: string | null;
  status: string;
  displayOrder: number;
}

const statusLabels: Record<string, string> = {
  candidate: "候选中",
  active: "展示中",
  hidden: "隐藏",
};

const statusVariants: Record<string, "default" | "secondary" | "destructive"> =
  {
    candidate: "secondary",
    active: "default",
    hidden: "destructive",
  };

export default function AdminHallOfFamePage() {
  const [entries, setEntries] = useState<HallOfFameEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<HallOfFameEntry | null>(null);

  async function fetchEntriesData(): Promise<HallOfFameEntry[]> {
    const res = await fetch("/api/admin/hall-of-fame");
    if (!res.ok) throw new Error("获取名人堂列表失败");
    const { data } = (await res.json()) as { data?: HallOfFameEntry[] };
    return data ?? [];
  }

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        const data = await fetchEntriesData();
        if (!cancelled) {
          setEntries(data);
        }
      } catch {
        if (!cancelled) {
          toast.error("获取名人堂列表失败");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(data: HallOfFameFormData) {
    try {
      const url = editing
        ? `/api/admin/hall-of-fame/${editing.id}`
        : "/api/admin/hall-of-fame";
      const method = editing ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "操作失败" }));
        throw new Error(err.message);
      }
      toast.success(editing ? "已更新" : "已创建");
      setDialogOpen(false);
      setEditing(null);
      setLoading(true);
      try {
        const nextData = await fetchEntriesData();
        setEntries(nextData);
      } catch {
        toast.error("获取名人堂列表失败");
      } finally {
        setLoading(false);
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    }
  }

  async function handleDelete(id: string) {
    if (!confirm("确定隐藏此名人堂条目？")) return;
    try {
      const res = await fetch(`/api/admin/hall-of-fame/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error();
      toast.success("已隐藏");
      setLoading(true);
      try {
        const nextData = await fetchEntriesData();
        setEntries(nextData);
      } catch {
        toast.error("获取名人堂列表失败");
      } finally {
        setLoading(false);
      }
    } catch {
      toast.error("操作失败");
    }
  }

  return (
    <div className="px-4 lg:px-6">
      <div className="space-y-8">
        <PageHeader
          eyebrow="名人堂管理"
          title="名人堂管理"
          description="维护名人堂成员展示状态，并直接查看学生提交的标签、简介与管理员简介。"
          actions={
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="mr-1 size-4" />
              添加成员
            </Button>
          }
        />

        {loading ? (
          <p className="text-sm text-muted-foreground">加载中...</p>
        ) : entries.length === 0 ? (
          <Card>
            <CardContent className="p-8 text-center text-sm text-muted-foreground">
              暂无名人堂成员
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {entries.map((entry) => (
              <Card key={entry.id}>
                <CardContent className="flex items-start justify-between gap-4 p-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{entry.userName}</span>
                      <Badge variant={statusVariants[entry.status] ?? "secondary"}>
                        {statusLabels[entry.status] ?? entry.status}
                      </Badge>
                      <Badge variant="outline">{entry.tag}</Badge>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {entry.college ?? "未填写学院"} · 排序: {entry.displayOrder}
                    </p>
                    <div className="space-y-1 text-sm">
                      <p className="whitespace-pre-wrap text-slate-700">
                        学生简介：{entry.bio || "未填写"}
                      </p>
                      <p className="whitespace-pre-wrap text-slate-500">
                        管理员简介：{entry.adminBio || "未填写"}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditing(entry);
                        setDialogOpen(true);
                      }}
                    >
                      <Pencil className="mr-1 size-3.5" />
                      编辑
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => handleDelete(entry.id)}
                    >
                      <Trash2 className="mr-1 size-3.5" />
                      隐藏
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        <HallOfFameEditDialog
          key={`${editing?.id ?? "new"}-${dialogOpen ? "open" : "closed"}`}
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) setEditing(null);
          }}
          defaultValues={
            editing
              ? {
                  email: "",
                  tag: editing.tag,
                  bio: editing.bio,
                  adminBio: editing.adminBio ?? "",
                  status: editing.status as "candidate" | "active" | "hidden",
                  displayOrder: editing.displayOrder,
                }
              : undefined
          }
          onSave={handleSave}
          isEdit={!!editing}
        />
      </div>
    </div>
  );
}
