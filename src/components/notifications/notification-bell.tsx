"use client";

import { useState } from "react";
import { Bell } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { notices } from "@/lib/mock-data";

const publishedNotices = notices.filter((n) => n.status === "published");

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const unreadCount = publishedNotices.length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative text-slate-600 hover:bg-slate-100 hover:text-slate-950"
          aria-label="通知"
        >
          <Bell className="size-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-rose-500 text-[10px] font-bold text-white">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="border-b px-4 py-3">
          <h3 className="text-sm font-semibold">通知公告</h3>
        </div>
        <div className="max-h-72 overflow-y-auto">
          {publishedNotices.length === 0 ? (
            <div className="px-4 py-6 text-center text-sm text-muted-foreground">
              暂无新通知
            </div>
          ) : (
            publishedNotices.map((notice) => (
              <div
                key={notice.id}
                className="border-b border-border/50 px-4 py-3 last:border-b-0 hover:bg-slate-50"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-medium leading-5">{notice.title}</p>
                  {notice.priority !== "normal" && (
                    <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                      {notice.priority === "critical" ? "紧急" : "重要"}
                    </span>
                  )}
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                  {notice.content}
                </p>
                <p className="mt-1 text-xs text-muted-foreground/70">
                  {notice.publishedAt}
                </p>
              </div>
            ))
          )}
        </div>
        <div className="border-t px-4 py-2">
          <Button
            variant="ghost"
            size="sm"
            asChild
            className="w-full text-xs"
            onClick={() => setOpen(false)}
          >
            <Link href="/notifications">查看全部通知</Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
