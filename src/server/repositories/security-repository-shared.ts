import type {
  SecurityEventRecord,
  SecurityAlertRecord,
  SecurityActionRecord,
  SecurityActionReceiptRecord,
} from "@/lib/security/types";

export const memoryState = {
  events: [] as SecurityEventRecord[],
  alerts: [] as SecurityAlertRecord[],
  actions: [] as SecurityActionRecord[],
  receipts: [] as SecurityActionReceiptRecord[],
};

export function normalizePage(value: number | undefined, fallback: number) {
  if (!value || Number.isNaN(value) || value <= 0) return fallback;
  return Math.floor(value);
}

export function normalizePageSize(
  value: number | undefined,
  fallback: number,
  max = 200,
) {
  const next = normalizePage(value, fallback);
  return Math.min(next, max);
}

export function toIso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

export function asRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {} as Record<string, unknown>;
  }
  return value as Record<string, unknown>;
}

export function normalizeUuid(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      trimmed,
    )
  ) {
    return trimmed;
  }
  return null;
}
