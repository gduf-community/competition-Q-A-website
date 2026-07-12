import Link from "next/link";
import { ArrowRight, Download, Files, FolderOpenDot } from "lucide-react";

import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";
import { SpotlightCard } from "@/components/motion/spotlight-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DashedLine } from "@/components/ui/dashed-line";
import {
  getHomepageResourceActionLabel,
  getHomepageResourceHref,
  getHomepageResourceTypeLabel,
  type HomepageResourceRecord,
} from "@/lib/homepage-resource";

interface NewResourceBoardProps {
  resources: HomepageResourceRecord[];
}

export function NewResourceBoard({ resources }: NewResourceBoardProps) {
  return (
    <section id="resource-library" className="py-16 sm:py-20">
      <div className="mx-auto max-w-[1400px] px-4 md:px-6">
        <FadeInOnScroll direction="up">
          <div className="mb-10 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
                资料与指南
              </p>
              <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                常用报名资料一处直达
              </h2>
              <p className="text-base leading-relaxed text-muted-foreground">
                首页优先收拢模板、规则说明和常用附件，下载或查看都从这里进入。
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link href="/competitions">
                查看全部比赛资料
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
        </FadeInOnScroll>

        <DashedLine className="mb-10" />

        {resources.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {resources.map((resource, index) => (
              <FadeInOnScroll
                key={resource.id}
                direction="up"
                delay={Math.min(index * 0.06, 0.24)}
              >
                <SpotlightCard
                  className="glass-3 h-full rounded-xl border border-border/50 p-5"
                  spotlightColor="rgba(59,130,246,0.12)"
                >
                  <div className="flex h-full flex-col gap-4">
                    <div className="flex items-center justify-between gap-3">
                      <Badge variant="secondary" className="rounded-full">
                        {getHomepageResourceTypeLabel(resource.title)}
                      </Badge>
                      {resource.downloadHref ? (
                        <Download className="size-4 text-primary" />
                      ) : (
                        <Files className="size-4 text-muted-foreground" />
                      )}
                    </div>
                    <div className="space-y-2">
                      <h3 className="text-base font-semibold leading-6 text-foreground">
                        {resource.title}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        {resource.competitionTitle}
                      </p>
                    </div>
                    <p className="flex-1 text-sm leading-6 text-muted-foreground">
                      {resource.competitionSummary}
                    </p>
                    <Button asChild variant="outline" className="justify-between">
                      <Link href={getHomepageResourceHref(resource)}>
                        {getHomepageResourceActionLabel(resource)}
                        <ArrowRight className="size-4" />
                      </Link>
                    </Button>
                  </div>
                </SpotlightCard>
              </FadeInOnScroll>
            ))}
          </div>
        ) : (
          <div className="glass-2 rounded-xl border border-dashed border-border p-8 text-center">
            <div className="mb-3 inline-flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <FolderOpenDot className="size-5" />
            </div>
            <p className="font-medium text-foreground">当前暂无可公开资料</p>
            <p className="mt-1 text-sm text-muted-foreground">
              比赛附件发布后会自动同步到首页资料区。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
