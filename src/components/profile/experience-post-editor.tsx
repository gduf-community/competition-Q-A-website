"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Save, Send, Upload } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { z } from "zod";

import { fetchWithCsrf } from "@/lib/security/csrf-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const postSchema = z.object({
  title: z.string().min(1, "标题不能为空").max(300),
  competitionTitle: z.string().max(300).default(""),
  awardLevel: z.string().max(120).default(""),
  content: z.string().default(""),
  coverImage: z.string().nullable().optional(),
});

type PostFormValues = z.infer<typeof postSchema>;

interface ExperiencePostEditorProps {
  postId?: string;
  defaultValues?: {
    title: string;
    competitionTitle: string;
    awardLevel: string;
    content: string;
    coverImage: string;
  };
}

export function ExperiencePostEditor({
  postId,
  defaultValues,
}: ExperiencePostEditorProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);
  const isNew = !postId;

  const form = useForm<PostFormValues>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(postSchema) as any,
    defaultValues: defaultValues ?? {
      title: "",
      competitionTitle: "",
      awardLevel: "",
      content: "",
      coverImage: "",
    },
  });

  useEffect(() => {
    form.reset(
      defaultValues ?? {
        title: "",
        competitionTitle: "",
        awardLevel: "",
        content: "",
        coverImage: "",
      },
    );
  }, [defaultValues, form]);

  async function uploadCover(file: File) {
    if (!file.name.toLowerCase().endsWith(".png")) {
      throw new Error("仅支持上传 PNG 格式奖状图片");
    }

    const formData = new FormData();
    formData.set("scope", "experience_cover");
    formData.append("files", file);

    const response = await fetchWithCsrf("/api/uploads", {
      method: "POST",
      body: formData,
    });
    const payload = (await response.json()) as {
      files?: Array<{ publicUrl: string }>;
      message?: string;
    };
    if (!response.ok) {
      throw new Error(payload.message ?? "上传奖状失败");
    }
    const url = payload.files?.[0]?.publicUrl;
    if (!url) {
      throw new Error("上传成功但未返回文件地址");
    }
    return url;
  }

  async function handleCoverFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    setUploadingCover(true);
    try {
      const coverUrl = await uploadCover(file);
      form.setValue("coverImage", coverUrl, { shouldDirty: true, shouldValidate: true });
      toast.success("奖状图片上传成功");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "上传奖状失败");
    } finally {
      setUploadingCover(false);
      event.target.value = "";
    }
  }

  async function onSave(values: PostFormValues) {
    setSubmitting(true);
    try {
      const payload = {
        title: values.title,
        competitionTitle: values.competitionTitle || null,
        awardLevel: values.awardLevel || null,
        content: values.content,
        coverImage: values.coverImage || null,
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
        coverImage: values.coverImage || null,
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
                      <Input placeholder="如：全国大学生数学建模竞赛" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="awardLevel"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>获奖等级</FormLabel>
                    <FormControl>
                      <Input placeholder="如：国家级一等奖" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="coverImage"
                render={({ field }) => (
                  <FormItem className="sm:col-span-2">
                    <FormLabel>奖状图片（PNG）</FormLabel>
                    <FormControl>
                      <div className="space-y-3">
                        {field.value ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={field.value}
                            alt="奖状预览"
                            className="max-h-56 rounded-lg border border-border/70 object-contain"
                          />
                        ) : null}
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="inline-flex cursor-pointer items-center rounded-md border border-border px-3 py-2 text-sm text-foreground hover:bg-accent">
                            <Upload className="mr-1.5 size-4" />
                            {uploadingCover ? "上传中..." : "上传 PNG 图片"}
                            <input
                              type="file"
                              accept=".png,image/png"
                              className="hidden"
                              onChange={handleCoverFileChange}
                              disabled={uploadingCover}
                            />
                          </label>
                          {field.value ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => form.setValue("coverImage", "", { shouldDirty: true })}
                            >
                              清除图片
                            </Button>
                          ) : null}
                        </div>
                        <Input
                          value={field.value ?? ""}
                          readOnly
                          placeholder="上传后将自动填充图片地址"
                        />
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
              disabled={submitting || uploadingCover}
              onClick={form.handleSubmit(onSave)}
            >
              <Save className="mr-1 size-4" />
              {submitting ? "保存中..." : "保存草稿"}
            </Button>
            <Button
              type="button"
              disabled={submitting || uploadingCover}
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
