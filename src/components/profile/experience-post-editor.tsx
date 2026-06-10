"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Save, Send } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { z } from "zod";

import { fetchWithCsrf } from "@/lib/security/csrf-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const AWARD_OPTIONS = [
  { group: "国家级", options: ["国家级特等奖", "国家级一等奖", "国家级二等奖", "国家级三等奖", "国家级优秀奖"] },
  { group: "广东省级", options: ["广东省特等奖", "广东省一等奖", "广东省二等奖", "广东省三等奖", "广东省优秀奖"] },
  { group: "华南赛区", options: ["华南赛区特等奖", "华南赛区一等奖", "华南赛区二等奖", "华南赛区三等奖", "华南赛区优秀奖"] },
];

const postSchema = z.object({
  title: z.string().min(1, "标题不能为空").max(300),
  competitionTitle: z.string().max(300).default(""),
  awardLevel: z.string().max(500).default(""),
  content: z.string().default(""),
});

type PostFormValues = z.infer<typeof postSchema>;

interface CompetitionOption {
  id: string;
  title: string;
}

interface ExperiencePostEditorProps {
  postId?: string;
  defaultValues?: {
    title: string;
    competitionTitle: string;
    awardLevel: string;
    content: string;
  };
}

export function ExperiencePostEditor({
  postId,
  defaultValues,
}: ExperiencePostEditorProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [competitions, setCompetitions] = useState<CompetitionOption[]>([]);
  const [selectedAwards, setSelectedAwards] = useState<string[]>([]);
  const isNew = !postId;

  const form = useForm<PostFormValues>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(postSchema) as any,
    defaultValues: defaultValues ?? {
      title: "",
      competitionTitle: "",
      awardLevel: "",
      content: "",
    },
  });

  useEffect(() => {
    form.reset(
      defaultValues ?? {
        title: "",
        competitionTitle: "",
        awardLevel: "",
        content: "",
      },
    );
    if (defaultValues?.awardLevel) {
      setSelectedAwards(defaultValues.awardLevel.split("、").filter(Boolean));
    } else {
      setSelectedAwards([]);
    }
  }, [defaultValues, form]);

  useEffect(() => {
    fetch("/api/competitions")
      .then((res) => res.json())
      .then((data: { competitions?: CompetitionOption[] }) => {
        if (data.competitions) {
          setCompetitions(data.competitions);
        }
      })
      .catch(() => {
        // silently fail, user can still type
      });
  }, []);

  const toggleAward = useCallback(
    (award: string) => {
      setSelectedAwards((prev) => {
        const next = prev.includes(award)
          ? prev.filter((a) => a !== award)
          : [...prev, award];
        form.setValue("awardLevel", next.join("、"), { shouldDirty: true });
        return next;
      });
    },
    [form],
  );

  async function onSave(values: PostFormValues) {
    setSubmitting(true);
    try {
      const payload = {
        title: values.title,
        competitionTitle: values.competitionTitle || null,
        awardLevel: values.awardLevel || null,
        content: values.content,
        coverImage: null,
      };

      const url = isNew
        ? "/api/me/experience-posts"
        : `/api/me/experience-posts/${postId}`;
      const method = isNew ? "POST" : "PUT";

      const res = await fetchWithCsrf(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ message: "保存失败" }));
        throw new Error(err.message);
      }

      toast.success(isNew ? "成果记录已创建" : "成果记录已保存");
      router.push("/me/achievements");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function onSaveAndSubmit(values: PostFormValues) {
    setSubmitting(true);
    try {
      const payload = {
        title: values.title,
        competitionTitle: values.competitionTitle || null,
        awardLevel: values.awardLevel || null,
        content: values.content,
        coverImage: null,
      };

      let id = postId;

      if (isNew) {
        const createRes = await fetchWithCsrf("/api/me/experience-posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!createRes.ok) {
          const err = await createRes
            .json()
            .catch(() => ({ message: "创建失败" }));
          throw new Error(err.message);
        }
        const { data } = await createRes.json();
        id = data.id;
      } else {
        const updateRes = await fetchWithCsrf(`/api/me/experience-posts/${postId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!updateRes.ok) {
          const err = await updateRes
            .json()
            .catch(() => ({ message: "保存失败" }));
          throw new Error(err.message);
        }
      }

      const submitRes = await fetchWithCsrf(
        `/api/me/experience-posts/${id}/submit`,
        { method: "POST" },
      );
      if (!submitRes.ok) {
        const err = await submitRes
          .json()
          .catch(() => ({ message: "提交审核失败" }));
        throw new Error(err.message);
      }

      toast.success("成果记录已提交审核");
      router.push("/me/achievements");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    } finally {
      setSubmitting(false);
    }
  }

  const isBusy = submitting;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="sm" asChild>
          <Link href="/me/achievements">
            <ArrowLeft className="mr-1 size-4" />
            返回
          </Link>
        </Button>
        <h1 className="text-xl font-semibold text-slate-950">
          {isNew ? "新建成果记录" : "编辑成果记录"}
        </h1>
      </div>

      <Form {...form}>
        <form className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">成果信息</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="title"
                render={({ field }) => (
                  <FormItem className="sm:col-span-2">
                    <FormLabel>标题</FormLabel>
                    <FormControl>
                      <Input placeholder="成果标题" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="competitionTitle"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>关联比赛</FormLabel>
                    <FormControl>
                      {competitions.length > 0 ? (
                        <Select
                          value={field.value}
                          onValueChange={field.onChange}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="请选择比赛" />
                          </SelectTrigger>
                          <SelectContent>
                            {competitions.map((comp) => (
                              <SelectItem key={comp.id} value={comp.title}>
                                {comp.title}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input placeholder="加载比赛中…" disabled />
                      )}
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="awardLevel"
                render={() => (
                  <FormItem>
                    <FormLabel>获奖等级（可多选）</FormLabel>
                    <FormControl>
                      <div className="space-y-3 rounded-md border border-border p-3">
                        {selectedAwards.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {selectedAwards.map((award) => (
                              <Badge
                                key={award}
                                variant="secondary"
                                className="cursor-pointer"
                                onClick={() => toggleAward(award)}
                              >
                                {award} ✕
                              </Badge>
                            ))}
                          </div>
                        )}
                        {AWARD_OPTIONS.map((group) => (
                          <div key={group.group} className="space-y-1">
                            <p className="text-xs font-medium text-muted-foreground">
                              {group.group}
                            </p>
                            <div className="flex flex-wrap gap-x-4 gap-y-1">
                              {group.options.map((option) => (
                                <label
                                  key={option}
                                  className="flex items-center gap-1.5 text-sm cursor-pointer"
                                >
                                  <Checkbox
                                    checked={selectedAwards.includes(option)}
                                    onCheckedChange={() => toggleAward(option)}
                                  />
                                  {option}
                                </label>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">成果说明</CardTitle>
            </CardHeader>
            <CardContent>
              <FormField
                control={form.control}
                name="content"
                render={({ field }) => (
                  <FormItem>
                    <FormControl>
                      <Textarea
                        placeholder="请填写成果说明、经验总结等内容（支持 HTML）。"
                        rows={14}
                        className="font-mono text-sm"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </CardContent>
          </Card>

          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isBusy}
              onClick={form.handleSubmit(onSave)}
            >
              <Save className="mr-1 size-4" />
              {submitting ? "保存中..." : "保存草稿"}
            </Button>
            <Button
              type="button"
              disabled={isBusy}
              onClick={form.handleSubmit(onSaveAndSubmit)}
            >
              <Send className="mr-1 size-4" />
              {submitting ? "提交中..." : "保存并提交审核"}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}
