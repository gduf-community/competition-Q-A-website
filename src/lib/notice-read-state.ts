"use client";

import {
  getSafeStorageItem,
  setSafeStorageItem,
} from "@/lib/safe-storage";

export const NOTICE_READ_KEY = "read_notice_ids";
export const NOTICE_READ_EVENT = "notice-read-updated";

function notifyUpdated() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NOTICE_READ_EVENT));
}

export function getReadNoticeIds(): string[] {
  try {
    const raw = getSafeStorageItem(NOTICE_READ_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export function isNoticeRead(id: string): boolean {
  return getReadNoticeIds().includes(id);
}

export function markNoticeRead(id: string) {
  if (!id) return;
  const readIds = getReadNoticeIds();
  if (readIds.includes(id)) return;
  readIds.push(id);
  if (setSafeStorageItem(NOTICE_READ_KEY, JSON.stringify(readIds))) {
    notifyUpdated();
  }
}

export function markNoticesRead(ids: string[]) {
  if (ids.length === 0) return;
  const current = new Set(getReadNoticeIds());
  let changed = false;
  for (const id of ids) {
    if (!id || current.has(id)) continue;
    current.add(id);
    changed = true;
  }
  if (!changed) return;
  if (setSafeStorageItem(NOTICE_READ_KEY, JSON.stringify([...current]))) {
    notifyUpdated();
  }
}
