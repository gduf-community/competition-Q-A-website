"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface ExperienceInviteFormData {
  email: string;
  competitionTitle: string;
  awardLevel: string;
  title: string;
}

interface ExperienceInviteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvite: (data: ExperienceInviteFormData) => Promise<void>;
}

const emptyValues: ExperienceInviteFormData = {
  email: "",
  competitionTitle: "",
  awardLevel: "",
  title: "经验文章",
};

export function ExperienceInviteDialog({
  open,
  onOpenChange,
  onInvite,
}: ExperienceInviteDialogProps) {
  const [formData, setFormData] =
    useState<ExperienceInviteFormData>(emptyValues);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    if (!formData.email.trim()) return;
    setSubmitting(true);
    try {
      await onInvite({
        ...formData,
        title: formData.title.trim() || "经验文章",
      });
      setFormData(emptyValues);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setFormData(emptyValues);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>邀请撰写经验文章</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 py-4">
          <div className="grid gap-2">
            <Label htmlFor="email">用户邮箱 *</Label>
            <Input
              id="email"
              type="email"
              value={formData.email}
              onChange={(event) =>
                setFormData((current) => ({
                  ...current,
                  email: event.target.value,
                }))
              }
              placeholder="user@example.com"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="title">文章标题</Label>
            <Input
              id="title"
              value={formData.title}
              onChange={(event) =>
                setFormData((current) => ({
                  ...current,
                  title: event.target.value,
                }))
              }
              placeholder="经验文章"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="competitionTitle">关联比赛</Label>
            <Input
              id="competitionTitle"
              value={formData.competitionTitle}
              onChange={(event) =>
                setFormData((current) => ({
                  ...current,
                  competitionTitle: event.target.value,
                }))
              }
              placeholder="如：2026 全国大学生数学建模竞赛"
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="awardLevel">获奖等级</Label>
            <Input
              id="awardLevel"
              value={formData.awardLevel}
              onChange={(event) =>
                setFormData((current) => ({
                  ...current,
                  awardLevel: event.target.value,
                }))
              }
              placeholder="如：省一等奖"
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={submitting}>
            {submitting ? "邀请中..." : "发送邀请"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
