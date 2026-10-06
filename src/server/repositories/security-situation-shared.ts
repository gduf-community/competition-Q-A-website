import type {
  AccessPolicyConfig,
  AccessLogRecord,
  IpWhitelistEntryRecord,
  AccessPolicyRecord,
} from "@/lib/security/types";
export const POLICY_TYPE = "regional_access_control";

export const defaultAccessPolicyConfig: AccessPolicyConfig = {
  allowProvinces: ["广东省"],
  allowWhitelist: true,
  blockUnknownRegion: true,
  adminBypass: true,
  allowLocalhost: true,
};

export const memoryState = {
  sequence: 1,
  accessLogs: [] as AccessLogRecord[],
  whitelist: [] as IpWhitelistEntryRecord[],
  policy: {
    id: 1,
    name: "广东省访问策略",
    policyType: POLICY_TYPE,
    enabled: true,
    config: defaultAccessPolicyConfig,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as AccessPolicyRecord,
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
  const pageSize = normalizePage(value, fallback);
  return Math.min(pageSize, max);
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
