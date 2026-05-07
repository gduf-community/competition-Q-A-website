import Link from "next/link";
import { ArrowRight, UsersRound } from "lucide-react";

import type { ClubRecord } from "@/lib/data/clubs";
import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";
import { SpotlightCard } from "@/components/motion/spotlight-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DashedLine } from "@/components/ui/dashed-line";

interface HomeClubPreviewProps {
  clubs: ClubRecord[];
}

export function HomeClubPreview({ clubs }: HomeClubPreviewProps) {
  const previewClubs = clubs.slice(0, 4);

  return (
    <section id="clubs-preview" className="py-16 sm:py-20">
      <div className="mx-auto max-w-[1400px] px-4 md:px-6">
        <FadeInOnScroll direction="up">
          <div className="mb-10 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
                社团生态
              </p>
              <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                学院四大社团
              </h2>
              <p className="text-base leading-relaxed text-muted-foreground">
                先看每个社团擅长什么，再决定从哪条赛道开始积累竞赛经验。
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link href="/clubs">
                查看全部社团
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
        </FadeInOnScroll>

        <DashedLine className="mb-10" />

        {previewClubs.length > 0 ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {previewClubs.map((club, index) => (
              <FadeInOnScroll
                key={club.id}
                direction="up"
                delay={Math.min(index * 0.06, 0.18)}
              >
                <SpotlightCard
                  className="glass-3 h-full rounded-xl border border-border/50 p-5"
                  spotlightColor="rgba(168,85,247,0.11)"
                >
                  <div className="flex h-full flex-col gap-4">
                    <div className="flex items-center justify-between">
                      <Badge variant="secondary" className="rounded-full">
                        {club.shortName}
                      </Badge>
                      <UsersRound className="size-4 text-primary" />
                    </div>
                    <div className="space-y-2">
                      <h3 className="text-base font-semibold text-foreground">{club.name}</h3>
                      <p className="text-sm text-muted-foreground">{club.slogan}</p>
                    </div>
                    <p className="line-clamp-3 flex-1 text-sm leading-6 text-muted-foreground">
                      {club.description}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {club.focusAreas.slice(0, 2).map((area) => (
                        <span
                          key={area}
                          className="rounded-full border border-border/60 bg-background/60 px-2 py-1 text-xs text-muted-foreground"
                        >
                          {area}
                        </span>
                      ))}
                    </div>
                  </div>
                </SpotlightCard>
              </FadeInOnScroll>
            ))}
          </div>
        ) : (
          <div className="glass-2 rounded-xl border border-dashed border-border p-8 text-center">
            <p className="font-medium text-foreground">社团信息准备中</p>
            <p className="mt-1 text-sm text-muted-foreground">
              社团页面上线后，首页会自动展示四大社团预览。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

