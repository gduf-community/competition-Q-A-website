import type {
  AccessPolicyConfig,
  IpWhitelistEntryRecord,
  AccessPolicyRecord,
} from "@/lib/security/types";
import { randomUUID } from "node:crypto";
import { asRecord, normalizeUuid, toIso } from "./security-repository-shared";
import { defaultAccessPolicyConfig, memoryState, POLICY_TYPE } from "./security-situation-shared";
import { ipWhitelist, accessPolicy, securityEvents } from "@/lib/db/schema";
import type { SessionUser } from "@/lib/auth/session";
import { resolveCurrentSessionUser } from "@/lib/auth/operator-session";
import { canManageSecurityCenter } from "@/lib/auth/authorization";
import { isDemoDataEnabled } from "@/lib/db/config";
import { getDb } from "@/lib/db/client";
import { eq, desc, and, or, isNull, gte, gt, inArray, sql } from "drizzle-orm";
import {
  normalizeCidrInput,
  normalizeIp,
  cidrContainsIp,
} from "@/lib/security/ip-utils";

const WHITELIST_CACHE_TTL_MS = 30_000;

let whitelistCache: {
  expiresAt: number;
  entries: Array<{ id: number; cidr: string; expiresAt: Date | null }>;
} | null = null;

export function invalidateIpWhitelistCache() {
  whitelistCache = null;
}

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

async function readAccessPolicy() {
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
    .onConflictDoNothing({ target: accessPolicy.policyType })
    .returning();
  if (created) return mapPolicyRow(created);
  const [existing] = await db.select().from(accessPolicy).where(eq(accessPolicy.policyType, POLICY_TYPE)).limit(1);
  if (!existing) throw new Error("Access policy unavailable.");
  return mapPolicyRow(existing);
}

const policyInstanceId = randomUUID();
type PolicySnapshot = { value: AccessPolicyRecord; expiresAt: number };
let policySnapshot: PolicySnapshot | undefined;
let policyLoading: Promise<PolicySnapshot | undefined> | undefined;

async function loadPolicyLease(): Promise<PolicySnapshot | undefined> {
  // The local monotonic deadline starts BEFORE all SQL and is shorter than the
  // server lease. A delayed response or a disconnected reader cannot extend it.
  const expiresAt = performance.now() + 900;
  return getDb().transaction(async tx => {
    const gate = await tx.execute<{ acquired: boolean }>(sql`SELECT pg_try_advisory_xact_lock_shared(867091235) AS acquired`);
    if (!gate.rows[0]?.acquired) return undefined;
    // This must be a second READ COMMITTED statement, after taking the gate:
    // a statement snapshot taken before an intervening writer could be stale.
    const rows = await tx.execute<Omit<typeof accessPolicy.$inferSelect, "id" | "createdAt" | "updatedAt"> & { id: string; createdAt: string; updatedAt: string }>(sql`
      WITH snapshot AS MATERIALIZED (SELECT * FROM access_policy WHERE policy_type=${POLICY_TYPE} LIMIT 1),
      lease AS (INSERT INTO access_policy_cache_lease(instance_id,expires_at)
        SELECT ${policyInstanceId}::uuid,clock_timestamp()+interval '1 second' FROM snapshot
        ON CONFLICT(instance_id) DO UPDATE SET expires_at=excluded.expires_at RETURNING instance_id)
      SELECT p.id,p.name,p.policy_type AS "policyType",p.enabled,p.config,p.created_at AS "createdAt",p.updated_at AS "updatedAt"
      FROM snapshot p CROSS JOIN lease`);
    const row = rows.rows[0];
    const id = Number(row?.id);
    if (row && (!Number.isSafeInteger(id) || id <= 0)) throw new Error("Invalid access policy identity.");
    return row ? { value: mapPolicyRow({ ...row, id, createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt) }), expiresAt } : undefined;
  }, { isolationLevel: "read committed" });
}

export async function getAccessPolicy() {
  if (isDemoDataEnabled()) return memoryState.policy;
  if (policySnapshot && performance.now() < policySnapshot.expiresAt) return policySnapshot.value;
  if (!policyLoading) policyLoading = loadPolicyLease().finally(() => { policyLoading = undefined; });
  const loaded = await policyLoading;
  if (loaded && performance.now() < loaded.expiresAt) {
    policySnapshot = loaded;
    return loaded.value;
  }
  // A writer owns the gate, the row needs initialization, or loading exceeded
  // the local budget. Read current DB state without creating a stale cache entry.
  return readAccessPolicy();
}

export async function updateAccessPolicy(input: {
  enabled?: boolean;
  config?: Partial<AccessPolicyConfig>;
  actor?: SessionUser;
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
  const updated = await db.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '10s'`);
    const [fresh] = await tx.select().from(accessPolicy).where(eq(accessPolicy.id, current.id)).for("update");
    if (!fresh) throw new Error("Access policy unavailable.");
    if (input.actor) {
      const actor = input.actor.id ? await resolveCurrentSessionUser(input.actor.id, input.actor.sessionVersion ?? 0, tx) : undefined;
      if (!actor || !canManageSecurityCenter(actor) || (input.actor.sessionExpiresAt !== undefined && input.actor.sessionExpiresAt <= Date.now())) throw new Error("Forbidden.");
    }
    const [row] = await tx
      .update(accessPolicy)
      .set({
        enabled: input.enabled ?? fresh.enabled,
        config: toPolicyConfigJson({ ...normalizePolicyConfig(fresh.config), ...(input.config ?? {}) }),
        updatedAt: new Date(),
      })
      .where(eq(accessPolicy.id, current.id))
      .returning();
    if (input.actor) await tx.insert(securityEvents).values({ source: "admin", eventType: "security.access_policy.updated", severity: "high", userId: input.actor.id,
      metadataJson: { policyId: row.id, before: { enabled: fresh.enabled, config: fresh.config }, after: { enabled: row.enabled, config: row.config } } });
    return row;
  });
  policySnapshot = undefined;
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

export async function deleteIpWhitelistEntry(id: number, actor?: SessionUser) {
  if (isDemoDataEnabled()) {
    const before = memoryState.whitelist.length;
    memoryState.whitelist = memoryState.whitelist.filter(
      (item) => item.id !== id,
    );
    whitelistCache = null;
    return before !== memoryState.whitelist.length;
  }

  const db = getDb();
  const deleted = await db.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '5s'`);
    await tx.execute(sql`set local statement_timeout = '10s'`);
    if (actor) {
      await tx.select({ id: ipWhitelist.id }).from(ipWhitelist).where(eq(ipWhitelist.id, id)).for("update");
      const current = actor.id ? await resolveCurrentSessionUser(actor.id, actor.sessionVersion ?? 0, tx) : undefined;
      if (!current || !canManageSecurityCenter(current) || (actor.sessionExpiresAt !== undefined && actor.sessionExpiresAt <= Date.now())) throw new Error("Forbidden.");
    }
    const rows = await tx
      .delete(ipWhitelist)
      .where(eq(ipWhitelist.id, id))
      .returning();
    if (actor && rows.length) await tx.insert(securityEvents).values({ source: "admin", eventType: "security.ip_whitelist.deleted", severity: "medium", userId: actor.id,
      metadataJson: { entryId: id, ipCidr: rows[0].ipCidr } });
    return rows;
  });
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
      .select({ id: ipWhitelist.id, cidr: ipWhitelist.ipCidr, expiresAt: ipWhitelist.expiresAt })
      .from(ipWhitelist)
      .where(
        and(
          eq(ipWhitelist.enabled, true),
          or(isNull(ipWhitelist.expiresAt), gte(ipWhitelist.expiresAt, now)),
        ),
      );
    whitelistCache = {
      expiresAt: nowTs + WHITELIST_CACHE_TTL_MS,
      entries: rows,
    };
  }

  const candidates = whitelistCache.entries.filter((entry) =>
    (!entry.expiresAt || entry.expiresAt.getTime() > nowTs) && cidrContainsIp(entry.cidr, normalizedIp),
  );
  if (!candidates.length) return false;
  // Cached candidates cannot authorize a deleted, disabled or expired entry on another replica.
  const current = await getDb().select({ cidr: ipWhitelist.ipCidr }).from(ipWhitelist).where(and(
    inArray(ipWhitelist.id, candidates.map(entry => entry.id)), eq(ipWhitelist.enabled, true),
    or(isNull(ipWhitelist.expiresAt), gt(ipWhitelist.expiresAt, now)),
  ));
  return current.some(entry => cidrContainsIp(entry.cidr, normalizedIp));
}
