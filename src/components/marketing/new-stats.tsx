"use client";

import Link from "next/link";
import {
  ArrowRight,
  BellRing,
  FileText,
  FolderOpenDot,
  Sparkles,
} from "lucide-react";

import { AnimatedCounter } from "@/components/motion/animated-counter";

interface StatItem {
  href: string;
  label: string;
  value: string;
  numericValue?: number;
  suffix?: string;
  description: string;
}

interface NewStatsProps {
  items: StatItem[];
}

const icons = [Sparkles, BellRing, FolderOpenDot, FileText];

export function NewStats({ items }: NewStatsProps) {
  return (
    <section className="relative py-16 sm:py-20">
      <div className="mx-auto max-w-[1400px] px-4 md:px-6">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {items.map((item, index) => {
            const Icon = icons[index % icons.length];
            return (
              <Link
                key={item.label}
                href={item.href}
                className="group glass-3 flex flex-col gap-4 rounded-xl p-5 transition hover:scale-[1.02]"
              >
                <div className="flex items-center justify-between">
                  <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon className="size-5" />
                  </div>
                  <ArrowRight className="size-4 text-muted-foreground transition group-hover:translate-x-1 group-hover:text-foreground" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-medium text-muted-foreground">{item.label}</p>
                  <p className="text-3xl font-bold tracking-tight text-foreground">
                    {item.numericValue != null ? (
                      <AnimatedCounter value={item.numericValue} suffix={item.suffix} />
                    ) : (
                      item.value
                    )}
                  </p>
                </div>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {item.description}
                </p>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
