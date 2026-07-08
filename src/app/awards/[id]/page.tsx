import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Award, Calendar, Trophy } from "lucide-react";

import { NewFooter } from "@/components/marketing/new-footer";
import { NewNavbar } from "@/components/marketing/new-navbar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { auth } from "@/lib/auth/auth";
import { getVisibleAwardById, type TeamMember } from "@/server/repositories/award-showcase-repository";

interface AwardDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function AwardDetailPage({
  params,
}: AwardDetailPageProps) {
  const { id } = await params;
  const [session, award] = await Promise.all([auth(), getVisibleAwardById(id)]);

  if (!award) {
    notFound();
  }

  const currentUser = session?.user
    ? {
        name: session.user.name ?? "未命名用户",
        role: session.user.role,
      }
    : null;

  const isDynamicUploadRoute =
    award.imageUrl.startsWith("/api/uploads?") ||
    award.imageUrl.includes("/api/uploads?");
  const isExternalImage =
    award.imageUrl.startsWith("http://") ||
    award.imageUrl.startsWith("https://");

  return (
    <div className="min-h-screen bg-[linear-gradient(180deg,#f8f6ef_0%,#fcfbf8_45%,#f3efe5_100%)]">
      <NewNavbar currentUser={currentUser} />
      <main className="mx-auto max-w-6xl px-4 py-10 md:px-6 md:py-14">
        <div className="space-y-6">
          <Link
            href="/#honor-showcase"
            className="inline-flex items-center gap-1.5 text-sm text-slate-500 transition-colors hover:text-slate-900"
          >
            <ArrowLeft className="size-4" />
            返回首页荣誉展示
          </Link>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_360px]">
            <Card className="overflow-hidden border-slate-200/70 bg-white/92 shadow-sm">
              <CardContent className="p-0">
                <div className="relative aspect-[4/3] w-full bg-slate-100">
                  <Image
                    src={award.imageUrl}
                    alt={`${award.competitionTitle} 奖状`}
                    fill
                    unoptimized={isDynamicUploadRoute || isExternalImage}
                    sizes="(max-width: 1024px) 100vw, 60vw"
                    className="object-contain"
                    priority
                  />
                </div>
              </CardContent>
            </Card>

            <Card className="border-slate-200/70 bg-white/96 shadow-sm">
              <CardContent className="flex h-full flex-col gap-5 p-6">
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-amber-700">
                    <Trophy className="size-5" />
                    <span className="text-sm font-medium">奖状详情</span>
                  </div>
                  <div className="space-y-2">
                    <h1 className="text-2xl font-semibold tracking-tight text-slate-950">
                      {award.competitionTitle}
                    </h1>
                    <p className="text-sm leading-6 text-slate-600">
                      首页作品墙展示的获奖证书，可查看证书大图与基础获奖信息。
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {award.awardLevel ? (
                    <Badge
                      variant="secondary"
                      className="rounded-full bg-amber-50 text-amber-800 hover:bg-amber-50"
                    >
                      <Award className="size-3" />
                      {award.awardLevel}
                    </Badge>
                  ) : null}
                  <Badge
                    variant="outline"
                    className="rounded-full border-slate-200 bg-slate-50 text-slate-700"
                  >
                    获奖人：{award.userName}
                  </Badge>
                  <Badge
                    variant="outline"
                    className="rounded-full border-slate-200 bg-slate-50 text-slate-700"
                  >
                    <Calendar className="size-3" />
                    {new Date(award.createdAt).toLocaleDateString("zh-CN")}
                  </Badge>
                </div>

                {/* 团队信息显示 */}
                {award.teamName || award.teamMembersJson.length > 0 ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 text-indigo-700">
                      <svg className="size-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
                      </svg>
                      <span className="text-sm font-medium">团队信息</span>
                    </div>
                    
                    {award.teamName && (
                      <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-4">
                        <p className="text-sm font-semibold text-indigo-900">
                          团队名称：{award.teamName}
                        </p>
                      </div>
                    )}
                    
                    {award.teamMembersJson.length > 0 && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-slate-500 uppercase tracking-wider">
                          团队成员
                        </p>
                        <div className="space-y-2">
                          {award.teamMembersJson.map((member: TeamMember, index) => (
                            <div key={index} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-3">
                              <div className="flex size-8 items-center justify-center rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
                                {member.name?.charAt(0) || '?'}
                              </div>
                              <div className="flex-1">
                                <p className="text-sm font-medium text-slate-900">
                                  {member.name || ''}
                                </p>
                                <p className="text-xs text-slate-500">
                                  {member.role && (
                                    <span className="inline-flex items-center gap-1">
                                      <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                                        {member.role}
                                      </span>
                                    </span>
                                  )}
                                  {member.college && (
                                    <span className="ml-2">
                                      {member.college}
                                    </span>
                                  )}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                <div className="rounded-2xl border border-slate-200/80 bg-slate-50/80 p-4 text-sm text-slate-600">
                  该奖状已通过审核，并被管理员选入首页荣誉展示区。
                </div>

                <div className="mt-auto flex flex-wrap gap-3">
                  <Button asChild>
                    <Link href={`/competitions/${award.competitionId}`}>
                      查看相关比赛
                    </Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link href="/hall-of-fame">查看名人堂</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </main>
      <NewFooter />
    </div>
  );
}
