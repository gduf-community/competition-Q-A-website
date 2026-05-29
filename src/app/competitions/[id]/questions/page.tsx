import Link from "next/link";
import { ChevronRight, LogIn } from "lucide-react";
import { notFound } from "next/navigation";

import { auth } from "@/lib/auth/auth";
import { isContentManagerRole } from "@/lib/auth/authorization";
import { PortalFooter } from "@/components/marketing/portal-footer";
import { PortalNavbar } from "@/components/marketing/portal-navbar";
import { Section } from "@/components/marketing/section";
import { AskQuestionForm } from "@/components/questions/ask-question-form";
import { QuestionList } from "@/components/questions/question-list";
import { Button } from "@/components/ui/button";
import { getCompetitionById } from "@/server/repositories/competition-repository";
import { listQuestionsByCompetition } from "@/server/repositories/question-repository";

export default async function QuestionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [competition, session] = await Promise.all([
    getCompetitionById(id),
    auth(),
  ]);

  if (!competition) {
    notFound();
  }
  const canViewDraft = session?.user?.role
    ? isContentManagerRole(session.user.role)
    : false;
  if (competition.status === "draft" && !canViewDraft) {
    notFound();
  }

  const isLoggedIn = Boolean(session?.user);
  const currentUser = session?.user
    ? {
        name: session.user.name ?? "未命名用户",
        role: session.user.role,
      }
    : null;
  const questions = await listQuestionsByCompetition(id);

  return (
    <div className="min-h-screen bg-background">
      <PortalNavbar currentUser={currentUser} />
      <Section className="pb-10">
        <div className="mx-auto max-w-3xl space-y-6">
          <nav className="flex items-center gap-1 text-sm text-muted-foreground">
            <Link href="/competitions" className="hover:text-foreground">
              比赛列表
            </Link>
            <ChevronRight className="size-3.5" />
            <Link href={`/competitions/${id}`} className="hover:text-foreground">
              {competition.title}
            </Link>
            <ChevronRight className="size-3.5" />
            <span className="text-foreground">问答讨论</span>
          </nav>

          <div className="flex items-center justify-between">
            <h1 className="text-2xl font-semibold">问答讨论</h1>
          </div>

          <QuestionList questions={questions} />

          {isLoggedIn ? (
            <div className="rounded-xl border border-border/70 p-5">
              <h2 className="mb-4 font-medium">我要提问</h2>
              <AskQuestionForm competitionId={id} />
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-xl border border-dashed border-border/70 px-5 py-4">
              <p className="text-sm text-muted-foreground">登录后可参与讨论</p>
              <Button variant="outline" size="sm" asChild>
                <Link href="/sign-in">
                  <LogIn className="mr-1.5 size-3.5" />
                  登录
                </Link>
              </Button>
            </div>
          )}
        </div>
      </Section>
      <PortalFooter />
    </div>
  );
}
