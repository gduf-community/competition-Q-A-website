import type {
  AccessPolicyConfig,
  IpWhitelistEntryRecord,
  AccessPolicyRecord,
} from "@/lib/security/types";
import {
  asRecord,
  defaultAccessPolicyConfig,
  toIso,
  memoryState,
  normalizeUuid,
} from "./security-situation-shared";
import { ipWhitelist, accessPolicy } from "@/lib/db/schema";
import { isDemoDataEnabled } from "@/lib/db/config";
import { getDb } from "@/lib/db/client";
import { eq, desc, and, or, isNull, gte } from "drizzle-orm";
import {
  normalizeCidrInput,
  normalizeIp,
  cidrContainsIp,
} from "@/lib/security/ip-utils";

import { POLICY_TYPE } from "./security-situation-shared";

const WHITELIST_CACHE_TTL_MS = 30_000;

let whitelistCache: {
  expiresAt: number;
  cidrs: string[];
} | null = null;

function normalizePolicyConfig(input: unknown): AccessPolicyConfig {
  const record = asRecord(input);
  const allowProvinces = Array.isArray(record.allow_provinces)
    ? record.allow_provinces
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    : Array.isArray(record.allowProvinces)
      ? (record.allowProvinces as unknown[])
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
      : [];

  return {
    allowProvinces:
      allowProvinces.length > 0
        ? allowProvinces
        : defaultAccessPolicyConfig.allowProvinces,
    allowWhitelist:
      typeof record.allow_whitelist === "boolean"
        ? record.allow_whitelist
        : typeof record.allowWhitelist === "boolean"
          ? record.allowWhitelist
          : defaultAccessPolicyConfig.allowWhitelist,
    blockUnknownRegion:
      typeof record.block_unknown_region === "boolean"
        ? record.block_unknown_region
        : typeof record.blockUnknownRegion === "boolean"
          ? record.blockUnknownRegion
          : defaultAccessPolicyConfig.blockUnknownRegion,
    adminBypass:
      typeof record.admin_bypass === "boolean"
        ? record.admin_bypass
        : typeof record.adminBypass === "boolean"
          ? record.adminBypass
          : defaultAccessPolicyConfig.adminBypass,
    allowLocalhost:
      typeof record.allow_localhost === "boolean"
        ? record.allow_localhost
        : typeof record.allowLocalhost === "boolean"
          ? record.allowLocalhost
          : defaultAccessPolicyConfig.allowLocalhost,
  };
}

function mapWhitelistRow(
  row: typeof ipWhitelist.$inferSelect,
): IpWhitelistEntryRecord {
  return {
    id: row.id,
    ipCidr: row.ipCidr,
    remark: row.remark,
    createdBy: row.createdBy,
    enabled: row.enabled,
    expiresAt: toIso(row.expiresAt),
    createdAt: row.createdAt.toISOString(),
  };
}

function mapPolicyRow(
  row: typeof accessPolicy.$inferSelect,
): AccessPolicyRecord {
  return {
    id: row.id,
    name: row.name,
    policyType: row.policyType,
    enabled: row.enabled,
    config: normalizePolicyConfig(row.config),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPolicyConfigJson(config: AccessPolicyConfig) {
  return {
    allow_provinces: config.allowProvinces,
    allow_whitelist: config.allowWhitelist,
    block_unknown_region: config.blockUnknownRegion,
    admin_bypass: config.adminBypass,
    allow_localhost: config.allowLocalhost,
  };
}

export async function getAccessPolicy() {
  if (isDemoDataEnabled()) {
    return memoryState.policy;
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(accessPolicy)
    .where(eq(accessPolicy.policyType, POLICY_TYPE))
    .limit(1);
  if (rows.length > 0) {
    return mapPolicyRow(rows[0]);
  }

  const [created] = await db
    .insert(accessPolicy)
    .values({
      name: "广东省访问策略",
      policyType: POLICY_TYPE,
      enabled: true,
      config: toPolicyConfigJson(defaultAccessPolicyConfig),
    })
    .returning();
  return mapPolicyRow(created);
}

export async function updateAccessPolicy(input: {
  enabled?: boolean;
  config?: Partial<AccessPolicyConfig>;
}) {
  const current = await getAccessPolicy();
  const nextConfig: AccessPolicyConfig = {
    ...current.config,
    ...(input.config ?? {}),
  };

  if (isDemoDataEnabled()) {
    memoryState.policy = {
      ...current,
      enabled: input.enabled ?? current.enabled,
      config: nextConfig,
      updatedAt: new Date().toISOString(),
    };
    return memoryState.policy;
  }

  const db = getDb();
  const [updated] = await db
    .update(accessPolicy)
    .set({
      enabled: input.enabled ?? current.enabled,
      config: toPolicyConfigJson(nextConfig),
      updatedAt: new Date(),
    })
    .where(eq(accessPolicy.id, current.id))
    .returning();
  return mapPolicyRow(updated);
}

export async function listIpWhitelistEntries() {
  if (isDemoDataEnabled()) {
    return [...memoryState.whitelist].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }

  const db = getDb();
  const rows = await db
    .select()
    .from(ipWhitelist)
    .orderBy(desc(ipWhitelist.createdAt));
  return rows.map(mapWhitelistRow);
}

export async function createIpWhitelistEntry(input: {
  ipCidr: string;
  remark?: string | null;
  createdBy?: string | null;
  enabled?: boolean;
  expiresAt?: Date | null;
}) {
  const normalizedCidr = normalizeCidrInput(input.ipCidr);
  if (!normalizedCidr) {
    throw new Error("无效的 IP 或 CIDR 格式");
  }

  if (isDemoDataEnabled()) {
    const exists = memoryState.whitelist.some(
      (item) => item.ipCidr === normalizedCidr,
    );
    if (exists) {
      throw new Error(`CIDR ${normalizedCidr} 已存在于白名单中`);
    }
    const created: IpWhitelistEntryRecord = {
      id: ++memoryState.sequence,
      ipCidr: normalizedCidr,
      remark: input.remark ?? null,
      createdBy: normalizeUuid(input.createdBy ?? null),
      enabled: input.enabled ?? true,
      expiresAt: toIso(input.expiresAt),
      createdAt: new Date().toISOString(),
    };
    memoryState.whitelist.unshift(created);
    whitelistCache = null;
    return created;
  }

  const db = getDb();
  const duplicated = await db
    .select({ id: ipWhitelist.id })
    .from(ipWhitelist)
    .where(eq(ipWhitelist.ipCidr, normalizedCidr))
    .limit(1);
  if (duplicated.length > 0) {
    throw new Error(`CIDR ${normalizedCidr} 已存在于白名单中`);
  }

  const [created] = await db
    .insert(ipWhitelist)
    .values({
      ipCidr: normalizedCidr,
      remark: input.remark ?? null,
      createdBy: normalizeUuid(input.createdBy ?? null),
      enabled: input.enabled ?? true,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  whitelistCache = null;
  return mapWhitelistRow(created);
}

export async function deleteIpWhitelistEntry(id: number) {
  if (isDemoDataEnabled()) {
    const before = memoryState.whitelist.length;
    memoryState.whitelist = memoryState.whitelist.filter(
      (item) => item.id !== id,
    );
    whitelistCache = null;
    return before !== memoryState.whitelist.length;
  }

  const db = getDb();
  const deleted = await db
    .delete(ipWhitelist)
    .where(eq(ipWhitelist.id, id))
    .returning({ id: ipWhitelist.id });
  whitelistCache = null;
  return deleted.length > 0;
}

export async function checkIpWhitelisted(ip: string, now = new Date()) {
  const normalizedIp = normalizeIp(ip);
  if (!normalizedIp) {
    return false;
  }

  if (isDemoDataEnabled()) {
    return memoryState.whitelist.some((entry) => {
      if (!entry.enabled) return false;
      if (
        entry.expiresAt &&
        new Date(entry.expiresAt).getTime() <= now.getTime()
      )
        return false;
      return cidrContainsIp(entry.ipCidr, normalizedIp);
    });
  }

  const nowTs = now.getTime();
  if (!whitelistCache || whitelistCache.expiresAt <= nowTs) {
    const db = getDb();
    const rows = await db
      .select({ cidr: ipWhitelist.ipCidr })
      .from(ipWhitelist)
      .where(
        and(
          eq(ipWhitelist.enabled, true),
          or(isNull(ipWhitelist.expiresAt), gte(ipWhitelist.expiresAt, now)),
        ),
      );
    whitelistCache = {
      expiresAt: nowTs + WHITELIST_CACHE_TTL_MS,
      cidrs: rows.map((row) => row.cidr),
    };
  }

  return whitelistCache.cidrs.some((cidr) =>
    cidrContainsIp(cidr, normalizedIp),
  );
}
