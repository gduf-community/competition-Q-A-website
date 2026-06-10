"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function HallOfFameApplyForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [tag, setTag] = useState("");
  const [bio, setBio] = useState("");

  async function handleSubmit() {
    if (!tag.trim()) {
      toast.error("请填写你的竞赛标签");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/me/hall-of-fame", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag: tag.trim(), bio: bio.trim() }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "申请失败" }));
        throw new Error(err.message);
      }

      toast.success("申请已提交，等待管理员审核");
      setOpen(false);
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "申请失败");
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <Button onClick={() => setOpen(true)} className="w-full sm:w-auto">
        申请加入名人堂
      </Button>
    );
  }

  return (
    <Card className="border-slate-200/70 bg-white/92">
      <CardContent className="space-y-4 p-6">
        <h4 className="text-sm font-medium text-slate-700">
          申请加入名人堂
        </h4>
        <div className="grid gap-2">
          <Label htmlFor="hof-tag">竞赛标签</Label>
          <Input
            id="hof-tag"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder="如：数学建模国一选手、ACM 金牌"
            maxLength={120}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="hof-bio">个人简介</Label>
          <Textarea
            id="hof-bio"
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            rows={3}
            placeholder="简要介绍你的竞赛经历和成果"
            maxLength={500}
          />
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? "提交中…" : "提交申请"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
