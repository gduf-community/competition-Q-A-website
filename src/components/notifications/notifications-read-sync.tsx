"use client";

import { useEffect } from "react";

import { markNoticesRead } from "@/lib/notice-read-state";

interface NotificationsReadSyncProps {
  noticeIds: string[];
}

export function NotificationsReadSync({ noticeIds }: NotificationsReadSyncProps) {
  useEffect(() => {
    markNoticesRead(noticeIds);
  }, [noticeIds]);

  return null;
}
