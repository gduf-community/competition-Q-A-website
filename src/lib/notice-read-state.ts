"use client";

export const NOTICE_READ_KEY = "read_notice_ids";
export const NOTICE_READ_EVENT = "notice-read-updated";

function getStorage() {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

function notifyUpdated() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(NOTICE_READ_EVENT));
}

export function getReadNoticeIds(): string[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(NOTICE_READ_KEY);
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
  const storage = getStorage();
  if (!storage) return;
  const readIds = getReadNoticeIds();
  if (readIds.includes(id)) return;
  readIds.push(id);
  storage.setItem(NOTICE_READ_KEY, JSON.stringify(readIds));
  notifyUpdated();
}

export function markNoticesRead(ids: string[]) {
  if (ids.length === 0) return;
  const storage = getStorage();
  if (!storage) return;
  const current = new Set(getReadNoticeIds());
  let changed = false;
  for (const id of ids) {
    if (!id || current.has(id)) continue;
    current.add(id);
    changed = true;
  }
  if (!changed) return;
  storage.setItem(NOTICE_READ_KEY, JSON.stringify([...current]));
  notifyUpdated();
}
