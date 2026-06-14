"use client";

import { useTransition } from "react";
import { toast } from "@/lib/i18n/toast";

import { acceptAnswerAction } from "@/actions/questions";
import { AnswerCard } from "@/components/questions/answer-card";

interface Answer {
  id: string;
  authorName: string;
  authorImage?: string | null;
  body: string;
  isAccepted: boolean;
  createdAt: string;
}

interface QuestionDetailAnswersProps {
  answers: Answer[];
  questionId: string;
  competitionId: string;
  canAccept: boolean;
}

export function QuestionDetailAnswers({
  answers,
  questionId,
  competitionId,
  canAccept,
}: QuestionDetailAnswersProps) {
  const [, startTransition] = useTransition();

  function handleAccept(answerId: string) {
    startTransition(async () => {
      try {
        await acceptAnswerAction({
          answerId,
          questionId,
          competitionId,
        });
        toast.success("已采纳该回答");
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "操作失败，请重试。");
      }
    });
  }

  if (answers.length === 0) {
    return (
      <p className="py-4 text-center text-sm text-muted-foreground">
        暂无回答
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {answers.map((answer) => (
        <AnswerCard
          key={answer.id}
          {...answer}
          canAccept={canAccept}
          onAccept={handleAccept}
        />
      ))}
    </div>
  );
}
