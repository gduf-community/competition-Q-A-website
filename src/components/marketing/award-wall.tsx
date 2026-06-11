"use client";

import { useRef } from "react";
import {
  motion,
  useInView,
  useReducedMotion,
  useScroll,
  useTransform,
} from "framer-motion";
import { Award } from "lucide-react";

import type { AwardShowcaseRow } from "@/server/repositories/award-showcase-repository";
import { DirectUploadImage } from "@/components/shared/direct-upload-image";

interface AwardWallProps {
  awards: AwardShowcaseRow[];
}

function AwardCard({
  award,
  index,
}: {
  award: AwardShowcaseRow;
  index: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const isInView = useInView(ref, { once: true, margin: "-60px" });
  const prefersReducedMotion = useReducedMotion();

  const delay = Math.min(index * 0.08, 0.4);

  return (
    <motion.div
      ref={ref}
      style={{
        opacity: prefersReducedMotion ? 1 : isInView ? 1 : 0,
        transform: prefersReducedMotion
          ? "none"
          : isInView
            ? "translateY(0) scale(1)"
            : `translateY(${20 + (index % 3) * 10}px) scale(0.95)`,
        transition: `opacity 0.6s cubic-bezier(0.25,0.1,0.25,1) ${delay}s, transform 0.6s cubic-bezier(0.25,0.1,0.25,1) ${delay}s`,
      }}
      className="group relative overflow-hidden rounded-xl border border-border/50 bg-background/80 backdrop-blur-sm transition-shadow hover:shadow-lg hover:shadow-primary/5"
    >
      <div className="relative aspect-[4/3] overflow-hidden">
        <DirectUploadImage
          src={award.imageUrl}
          alt={award.competitionTitle}
          className="size-full"
          imgClassName="object-cover transition-transform duration-500 group-hover:scale-105"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
      </div>
      <div className="space-y-1 p-3">
        <p className="text-sm font-medium text-foreground line-clamp-1">
          {award.competitionTitle}
        </p>
        {award.awardLevel && (
          <p className="text-xs text-primary">{award.awardLevel}</p>
        )}
        <p className="text-xs text-muted-foreground">{award.userName}</p>
      </div>
    </motion.div>
  );
}

export function AwardWall({ awards }: AwardWallProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const prefersReducedMotion = useReducedMotion();

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start end", "end start"],
  });

  const gridY = useTransform(scrollYProgress, [0, 1], ["4%", "-4%"]);
  const gridScale = useTransform(scrollYProgress, [0, 0.5], [0.97, 1]);

  if (awards.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-border p-8 text-center">
        <Award className="mx-auto size-8 text-muted-foreground/50" />
        <p className="mt-3 text-sm font-medium text-foreground">
          奖状作品墙准备中
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          获奖证书上传后将在此展示
        </p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative">
      <motion.div
        style={
          prefersReducedMotion
            ? undefined
            : { y: gridY, scale: gridScale }
        }
        className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4"
      >
        {awards.map((award, index) => (
          <AwardCard key={award.id} award={award} index={index} />
        ))}
      </motion.div>
    </div>
  );
}
