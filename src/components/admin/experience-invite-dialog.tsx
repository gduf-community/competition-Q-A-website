"use client";

import { useEffect, useState } from "react";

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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface CompetitionOption {
  id: string;
  title: string;
}

export interface ExperienceInviteFormData {
  email: string;
  competitionId: string;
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
  competitionId: "",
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
  const [competitions, setCompetitions] = useState<CompetitionOption[]>([]);
  const [loadingCompetitions, setLoadingCompetitions] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;

    fetch("/api/admin/competitions")
      .then((res) => res.json())
      .then((data: { competitions?: CompetitionOption[] }) => {
        if (!cancelled) {
          setCompetitions(data.competitions ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCompetitions([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingCompetitions(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleSubmit() {
    if (!formData.email.trim() || !formData.competitionId) return;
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
        if (!next) {
          setFormData(emptyValues);
          setCompetitions([]);
          setLoadingCompetitions(true);
        }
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
            <Label>关联比赛 *</Label>
            <Select
              value={formData.competitionId}
              onValueChange={(value) =>
                setFormData((current) => ({
                  ...current,
                  competitionId: value,
                }))
              }
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={
                    loadingCompetitions ? "比赛加载中..." : "请选择关联比赛"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {competitions.map((competition) => (
                  <SelectItem key={competition.id} value={competition.id}>
                    {competition.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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
          <Button
            onClick={handleSubmit}
            disabled={submitting || loadingCompetitions || competitions.length === 0}
          >
            {submitting ? "邀请中..." : "发送邀请"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
