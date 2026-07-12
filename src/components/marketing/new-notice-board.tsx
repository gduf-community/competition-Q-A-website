import Link from "next/link";
import { ArrowRight, BellRing } from "lucide-react";

import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";
import { StaggerChildren } from "@/components/motion/stagger-children";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DashedLine } from "@/components/ui/dashed-line";
import type { PublishedNoticeRecord } from "@/server/repositories/notice-repository";
import { formatNoticeDate, getNoticeHref } from "@/lib/notice-format";

interface NewNoticeBoardProps {
  notices: PublishedNoticeRecord[];
}

function buildExcerpt(content: string) {
  const normalized = content
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) {
    return "公告详情已同步到对应页面，可前往查看完整内容。";
  }
  return normalized.length > 88 ? `${normalized.slice(0, 88)}...` : normalized;
}

function getNoticeScopeLabel(notice: PublishedNoticeRecord) {
  return notice.competitionTitle || "全站通知";
}

function getNoticeLinkLabel(notice: PublishedNoticeRecord) {
  return notice.competitionId ? "前往比赛详情" : "查看通知中心";
}

export function NewNoticeBoard({ notices }: NewNoticeBoardProps) {
  const [featuredNotice, ...secondaryNotices] = notices;

  return (
    <section id="latest-notices" className="py-16 sm:py-20">
      <div className="mx-auto max-w-[1400px] px-4 md:px-6">
        <FadeInOnScroll direction="up">
          <div className="mb-10 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
                通知公告
              </p>
              <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                近期安排和规则变化
              </h2>
              <p className="text-base leading-relaxed text-muted-foreground">
                公告区承接平台全站通知和比赛通知，核心变更会优先在这里同步。
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link href="/notifications">
                查看全部通知
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
        </FadeInOnScroll>

        <DashedLine className="mb-10" />

        {featuredNotice ? (
          <div className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
            <FadeInOnScroll direction="left" delay={0.1}>
              <div className="glass-4 flex h-full flex-col justify-between rounded-2xl p-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3">
                    <Badge variant="secondary" className="rounded-full">
                      最新发布
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {formatNoticeDate(featuredNotice.updatedAt)}
                    </span>
                  </div>
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">
                      {getNoticeScopeLabel(featuredNotice)}
                    </p>
                    <h3 className="text-2xl font-bold leading-8 text-foreground">
                      {featuredNotice.title}
                    </h3>
                  </div>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    {buildExcerpt(featuredNotice.content)}
                  </p>
                </div>
                <Button asChild className="mt-6 w-fit">
                  <Link href={getNoticeHref(featuredNotice)}>
                    {getNoticeLinkLabel(featuredNotice)}
                    <ArrowRight className="size-4" />
                  </Link>
                </Button>
              </div>
            </FadeInOnScroll>

            <StaggerChildren className="grid gap-3" staggerDelay={0.08}>
              {secondaryNotices.map((notice) => (
                <Link key={notice.id} href={getNoticeHref(notice)} className="group block">
                  <div className="glass-2 flex h-full flex-col gap-3 rounded-xl p-4 transition hover:scale-[1.01]">
                    <div className="flex items-start justify-between gap-3">
                      <BellRing className="mt-0.5 size-4 text-primary" />
                      <span className="text-xs text-muted-foreground">
                        {formatNoticeDate(notice.updatedAt)}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">
                        {getNoticeScopeLabel(notice)}
                      </p>
                      <h4 className="text-sm font-semibold text-foreground transition group-hover:text-primary">
                        {notice.title}
                      </h4>
                    </div>
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {buildExcerpt(notice.content)}
                    </p>
                  </div>
                </Link>
              ))}
            </StaggerChildren>
          </div>
        ) : (
          <FadeInOnScroll>
            <div className="glass-2 rounded-xl p-8 text-center">
              <p className="font-medium text-foreground">当前暂无已发布公告</p>
              <p className="mt-1 text-sm text-muted-foreground">
                通知发布后会优先展示在这里。
              </p>
            </div>
          </FadeInOnScroll>
        )}
      </div>
    </section>
  );
}
