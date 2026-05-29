import Link from "next/link";
import { ArrowRight, Award } from "lucide-react";

import { FadeInOnScroll } from "@/components/motion/fade-in-on-scroll";
import { Marquee } from "@/components/motion/marquee";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DashedLine } from "@/components/ui/dashed-line";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { HallOfFameRow } from "@/server/repositories/hall-of-fame-repository";

interface NewHallOfFameProps {
  entries: HallOfFameRow[];
}

function AvatarPlaceholder({
  name,
  image,
}: {
  name: string;
  image?: string | null;
}) {
  return (
    <Avatar className="size-16 border border-border/60">
      <AvatarImage
        src={image ?? undefined}
        alt={`${name} 头像`}
        className="object-cover"
      />
      <AvatarFallback className="bg-primary/10 text-xl font-bold text-primary">
        {name.charAt(0)}
      </AvatarFallback>
    </Avatar>
  );
}

function PersonCard({ entry }: { entry: HallOfFameRow }) {
  return (
    <Link href={`/profile/${entry.userId}`} className="block">
      <div className="glass-3 flex h-full w-[200px] flex-col items-center gap-3 rounded-xl p-5 text-center transition hover:scale-[1.02]">
        <AvatarPlaceholder name={entry.userName} image={entry.userImage} />
        <div className="space-y-1">
          <h4 className="text-sm font-semibold text-foreground">{entry.userName}</h4>
          <Badge variant="secondary" className="rounded-full text-xs">
            {entry.tag}
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{entry.bio}</p>
        <p className="text-xs text-muted-foreground/60">{entry.college}</p>
      </div>
    </Link>
  );
}

export function NewHallOfFame({ entries }: NewHallOfFameProps) {
  return (
    <section id="hall-of-fame" className="py-16 sm:py-20">
      <div className="mx-auto max-w-[1400px] px-4 md:px-6">
        <FadeInOnScroll direction="up">
          <div className="mb-10 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex items-start gap-4">
              <div className="flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Award className="size-5" />
              </div>
              <div className="space-y-2">
                <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
                  名人堂
                </p>
                <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl">
                  竞赛达人风采
                </h2>
                <p className="text-base leading-relaxed text-muted-foreground">
                  展示在各类竞赛中表现突出的同学，分享备赛经验与获奖心得。
                </p>
              </div>
            </div>
            <Button variant="outline" asChild>
              <Link href="/hall-of-fame">
                更多名人
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          </div>
        </FadeInOnScroll>

        <DashedLine className="mb-10" />

        {entries.length > 0 ? (
          <div className="relative overflow-hidden py-2">
            <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-16 bg-gradient-to-r from-background to-transparent" />
            <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-16 bg-gradient-to-l from-background to-transparent" />
            <Marquee speed={30} pauseOnHover>
              {entries.map((entry) => (
                <PersonCard key={entry.id} entry={entry} />
              ))}
            </Marquee>
          </div>
        ) : (
          <div className="glass-2 rounded-xl p-8 text-center">
            <p className="font-medium text-foreground">暂无名人堂成员</p>
            <p className="mt-1 text-sm text-muted-foreground">
              名人堂成员由管理员维护，敬请期待。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
