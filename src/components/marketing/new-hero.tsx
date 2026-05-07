import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  CalendarRange,
  FileText,
  MapPin,
  Trophy,
} from "lucide-react";

import { CompetitionStatusBadge } from "@/components/competitions/competition-status-badge";
import { Button } from "@/components/ui/button";
import Glow from "@/components/ui/glow";
import type { Competition, UserRole } from "@/lib/mock-data";

interface NewHeroProps {
  featuredCompetitions: Competition[];
  currentUser: { name: string; role: UserRole } | null;
}

function canAccessAdmin(role: UserRole) {
  return role === "super_admin" || role === "competition_admin" || role === "content_editor";
}

export function NewHero({ featuredCompetitions, currentUser }: NewHeroProps) {
  const [primaryCompetition, ...rest] = featuredCompetitions;
  const secondaryCards = rest.slice(0, 2);
  const secondaryActionHref = currentUser ? "/me/applications" : "/#resource-library";
  const secondaryActionLabel = currentUser ? "查看我的报名" : "查看报名指南";

  return (
    <section className="relative overflow-hidden pt-28 pb-16 sm:pt-36 sm:pb-24">
      {/* Background glow */}
      <Glow variant="top" className="opacity-40 dark:opacity-60" />

      <div className="relative mx-auto max-w-[1400px] px-4 md:px-6">
        <div className="grid gap-12 lg:grid-cols-[1.1fr_0.9fr] lg:gap-8">
          {/* Left: text content */}
          <div className="flex flex-col justify-center space-y-8">
            <div className="space-y-6">
              <div className="inline-flex animate-appear items-center gap-2 rounded-full border border-border/50 bg-card/80 px-4 py-1.5 text-sm text-muted-foreground backdrop-blur">
                <span className="inline-flex size-2 rounded-full bg-green-500" />
                学院竞赛官方门户
              </div>

              <h1 className="animate-appear text-4xl font-bold leading-[1.1] tracking-tight text-foreground delay-100 sm:text-5xl lg:text-6xl">
                把学院竞赛的
                <span className="text-primary">报名</span>
                入口、通知与资料收回到
                <span className="text-primary">同一张门面</span>
                上
              </h1>

              <p className="max-w-xl animate-appear text-base leading-relaxed text-muted-foreground delay-200 sm:text-lg">
                首页服务学生和教师完成真实任务：找比赛、看公告、下材料、查报名。
              </p>
            </div>

            <div className="flex animate-appear flex-wrap items-center gap-3 delay-300">
              <Button size="lg" asChild>
                <Link href="/competitions">
                  查看全部比赛
                  <ArrowRight className="size-4" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href={secondaryActionHref}>{secondaryActionLabel}</Link>
              </Button>
              {currentUser && canAccessAdmin(currentUser.role) && (
                <Button size="lg" variant="ghost" asChild>
                  <Link href="/admin">进入管理台</Link>
                </Button>
              )}
            </div>

            {/* Feature highlights */}
            <div className="grid animate-appear gap-3 delay-500 sm:grid-cols-3">
              {[
                { icon: BellRing, label: "公告统一查看" },
                { icon: FileText, label: "资料集中收拢" },
                { icon: Trophy, label: "重点赛事优先" },
              ].map((item) => (
                <div
                  key={item.label}
                  className="glass-3 flex items-center gap-3 rounded-xl px-4 py-3"
                >
                  <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <item.icon className="size-4" />
                  </div>
                  <span className="text-sm font-medium text-foreground">{item.label}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Right: featured competition card */}
          <div className="animate-appear delay-300 lg:pt-4">
            <div className="glass-4 overflow-hidden rounded-2xl p-6 shadow-xl">
              <div className="mb-4 flex items-center justify-between">
                <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
                  本周重点赛事
                </p>
                <Trophy className="size-5 text-primary" />
              </div>

              {primaryCompetition ? (
                <div className="space-y-5">
                  <div className="space-y-4 rounded-xl border border-border/50 bg-card/60 p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">
                          {primaryCompetition.category}
                        </p>
                        <h3 className="text-xl font-semibold leading-7 text-foreground">
                          {primaryCompetition.title}
                        </h3>
                      </div>
                      <CompetitionStatusBadge status={primaryCompetition.status} />
                    </div>
                    <p className="text-sm leading-6 text-muted-foreground">
                      {primaryCompetition.summary}
                    </p>
                    <div className="grid gap-2 text-sm sm:grid-cols-2">
                      <div className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2">
                        <CalendarRange className="size-3.5 text-primary" />
                        <span className="text-xs text-muted-foreground">{primaryCompetition.registrationWindow}</span>
                      </div>
                      <div className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2">
                        <MapPin className="size-3.5 text-primary" />
                        <span className="text-xs text-muted-foreground">{primaryCompetition.department}</span>
                      </div>
                    </div>
                    <Button asChild className="w-full">
                      <Link href={`/competitions/${primaryCompetition.id}`}>
                        前往比赛详情
                        <ArrowRight className="size-4" />
                      </Link>
                    </Button>
                  </div>

                  {secondaryCards.length > 0 && (
                    <div className="space-y-2">
                      {secondaryCards.map((c) => (
                        <Link
                          key={c.id}
                          href={`/competitions/${c.id}`}
                          className="group flex items-center justify-between rounded-lg border border-border/30 bg-card/40 px-4 py-3 transition hover:bg-accent/50"
                        >
                          <div>
                            <p className="text-sm font-medium text-foreground">{c.title}</p>
                            <p className="text-xs text-muted-foreground">{c.registrationWindow}</p>
                          </div>
                          <ArrowRight className="size-3.5 text-muted-foreground transition group-hover:translate-x-1 group-hover:text-foreground" />
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-border bg-muted/30 px-5 py-8 text-center">
                  <p className="font-medium text-foreground">当前暂无重点赛事</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    比赛发布后会自动进入首页展示区。
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
