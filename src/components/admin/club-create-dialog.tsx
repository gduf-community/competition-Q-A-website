"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "@/lib/i18n/toast";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fetchWithCsrf } from "@/lib/security/csrf-client";

interface ClubCreateDialogProps {
  onCreated: () => void;
}

const initialState = {
  slug: "",
  name: "",
  shortName: "",
  slogan: "",
  description: "",
};

export function ClubCreateDialog({ onCreated }: ClubCreateDialogProps) {
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState(initialState);

  async function handleSubmit() {
    if (!form.slug.trim() || !form.name.trim()) {
      toast.error("请填写 slug 与社团名称");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetchWithCsrf("/api/admin/clubs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: form.slug.trim(),
          name: form.name.trim(),
          shortName: form.shortName.trim() || undefined,
          slogan: form.slogan.trim() || undefined,
          description: form.description.trim() || undefined,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body.message ?? "创建失败");
      }
      toast.success("社团已创建");
      setForm(initialState);
      setOpen(false);
      onCreated();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "创建失败");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="mr-1 size-4" />
          新建社团
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新建社团</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="club-slug">Slug（用于访问链接，创建后不可修改）</Label>
            <Input
              id="club-slug"
              placeholder="例如：acm-team"
              value={form.slug}
              onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="club-name">社团名称</Label>
            <Input
              id="club-name"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="club-short-name">简称</Label>
            <Input
              id="club-short-name"
              value={form.shortName}
              onChange={(e) =>
                setForm((f) => ({ ...f, shortName: e.target.value }))
              }
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="club-slogan">口号</Label>
            <Input
              id="club-slogan"
              value={form.slogan}
              onChange={(e) => setForm((f) => ({ ...f, slogan: e.target.value }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="club-description">简介</Label>
            <Textarea
              id="club-description"
              rows={4}
              value={form.description}
              onChange={(e) =>
                setForm((f) => ({ ...f, description: e.target.value }))
              }
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? "创建中..." : "创建"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
