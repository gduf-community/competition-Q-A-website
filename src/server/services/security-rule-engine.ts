import { and, asc, desc, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isDemoDataEnabled } from "@/lib/db/config";
import { securityActions, securityEvents, securityRuleTargets } from "@/lib/db/schema";
import type { SecurityActionRecord, SecurityAlertInput, SecurityEventRecord } from "@/lib/security/types";
import { mapSecurityEventRow } from "@/server/repositories/security-event-repository";
import { mapSecurityActionRow } from "@/server/repositories/security-action-repository";
import { upsertSecurityAlerts } from "@/server/repositories/security-alert-repository";

const TEN_MINUTES_MS = 10 * 60 * 1000;
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const SENSITIVE_PATH_PATTERNS = [
  "/.env",
  "/.git",
  "/wp-admin",
  "/phpmyadmin",
  "/actuator/env",
];

interface GroupAggregate {
  targetType: "ip" | "user";
  targetValue: string;
  count: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  evidence: Array<Pick<SecurityEventRecord, "id" | "eventType" | "path" | "createdAt">>;
}

function addGroupEvent(
  map: Map<string, GroupAggregate>,
  key: string,
  targetType: "ip" | "user",
  targetValue: string,
  event: SecurityEventRecord,
) {
  const createdAt = new Date(event.createdAt);
  const existing = map.get(key);
  if (!existing) {
    map.set(key, {
      targetType,
      targetValue,
      count: 1,
      firstSeenAt: createdAt,
      lastSeenAt: createdAt,
      evidence: [
        {
          id: event.id,
          eventType: event.eventType,
          path: event.path,
          createdAt: event.createdAt,
        },
      ],
    });
    return;
  }

  existing.count += 1;
  if (createdAt < existing.firstSeenAt) existing.firstSeenAt = createdAt;
  if (createdAt > existing.lastSeenAt) existing.lastSeenAt = createdAt;
  if (existing.evidence.length < 20) {
    existing.evidence.push({
      id: event.id,
      eventType: event.eventType,
      path: event.path,
      createdAt: event.createdAt,
    });
  }
}

function computeWindowStart(value: Date, windowMs: number) {
  return new Date(Math.floor(value.getTime() / windowMs) * windowMs).toISOString();
}

function buildFingerprint(
  ruleId: string,
  targetType: string,
  targetValue: string,
  firstSeenAt: Date,
  windowMs: number,
) {
  const windowStart = computeWindowStart(firstSeenAt, windowMs);
  return `${ruleId}:${targetType}:${targetValue}:${windowStart}`;
}

export function buildSecurityAlerts(events: SecurityEventRecord[], recentActions: SecurityActionRecord[], now = new Date()) {
  const generatedAlerts: SecurityAlertInput[] = [];

  const loginFailByIp = new Map<string, GroupAggregate>();
  const permissionDeniedByUserOrIp = new Map<string, GroupAggregate>();
  const messageLimits = new Map<string, GroupAggregate>();
  const uploadRejectedByUser = new Map<string, GroupAggregate>();
  const suspiciousPathByIp = new Map<string, GroupAggregate>();

  for (const event of events) {
    if (event.eventType === "auth.login.failed" && event.ip) {
      addGroupEvent(loginFailByIp, `ip:${event.ip}`, "ip", event.ip, event);
    }

    if (event.eventType === "security.permission_denied") {
      const userTarget = event.userId ? `user:${event.userId}` : null;
      if (userTarget && event.userId) {
        addGroupEvent(
          permissionDeniedByUserOrIp,
          userTarget,
          "user",
          event.userId,
          event,
        );
      } else if (event.ip) {
        addGroupEvent(
          permissionDeniedByUserOrIp,
          `ip:${event.ip}`,
          "ip",
          event.ip,
          event,
        );
      }
    }

    if (event.eventType === "messaging.rate_limited" && event.userId && event.source === "app") {
      addGroupEvent(messageLimits, event.userId, "user", event.userId, event);
    }

    if (event.eventType === "security.upload_rejected" && event.userId) {
      addGroupEvent(
        uploadRejectedByUser,
        `user:${event.userId}`,
        "user",
        event.userId,
        event,
      );
    }

    const path = event.path?.toLowerCase() ?? "";
    const isSensitivePathEvent =
      event.eventType === "request.suspicious_path" ||
      SENSITIVE_PATH_PATTERNS.some((pattern) => path.includes(pattern));
    if (isSensitivePathEvent && event.ip) {
      addGroupEvent(suspiciousPathByIp, `ip:${event.ip}`, "ip", event.ip, event);
    }
  }

  for (const group of loginFailByIp.values()) {
    if (group.count < 20) continue;
    generatedAlerts.push({
      alertType: "brute_force_login",
      severity: "high",
      ruleId: "AUTH_LOGIN_FAIL_IP_BURST",
      targetType: group.targetType,
      targetValue: group.targetValue,
      summary: `同一 IP 在 10 分钟内登录失败 ${group.count} 次`,
      suggestedAction: "rate_limit_ip",
      eventCount: group.count,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
      evidence: {
        threshold: 20,
        windowMinutes: 10,
        samples: group.evidence,
      },
      fingerprint: buildFingerprint(
        "AUTH_LOGIN_FAIL_IP_BURST",
        group.targetType,
        group.targetValue,
        group.firstSeenAt,
        TEN_MINUTES_MS,
      ),
    });
  }

  for (const group of permissionDeniedByUserOrIp.values()) {
    if (group.count < 10) continue;
    generatedAlerts.push({
      alertType: "permission_probe",
      severity: "medium",
      ruleId: "PERMISSION_DENIED_BURST",
      targetType: group.targetType,
      targetValue: group.targetValue,
      summary: `同一${group.targetType === "user" ? "用户" : "IP"}在 10 分钟内权限拒绝 ${group.count} 次`,
      suggestedAction: "mark_risk_user",
      eventCount: group.count,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
      evidence: {
        threshold: 10,
        windowMinutes: 10,
        samples: group.evidence,
      },
      fingerprint: buildFingerprint(
        "PERMISSION_DENIED_BURST",
        group.targetType,
        group.targetValue,
        group.firstSeenAt,
        TEN_MINUTES_MS,
      ),
    });
  }

  for (const group of messageLimits.values()) {
    if (group.count < 10) continue;
    generatedAlerts.push({
      alertType: "messaging_abuse", severity: "medium", ruleId: "MESSAGING_LIMIT_BURST",
      targetType: "user", targetValue: group.targetValue,
      summary: `同一用户在 10 分钟内触发私聊限流 ${group.count} 次`,
      suggestedAction: "review_user", eventCount: group.count,
      firstSeenAt: group.firstSeenAt, lastSeenAt: group.lastSeenAt,
      evidence: { threshold: 10, windowMinutes: 10, samples: group.evidence },
      fingerprint: buildFingerprint("MESSAGING_LIMIT_BURST", "user", group.targetValue, group.firstSeenAt, TEN_MINUTES_MS),
    });
  }

  for (const group of uploadRejectedByUser.values()) {
    if (group.count < 5) continue;
    generatedAlerts.push({
      alertType: "suspicious_upload",
      severity: "medium",
      ruleId: "UPLOAD_REJECTED_BURST",
      targetType: group.targetType,
      targetValue: group.targetValue,
      summary: `同一用户在 10 分钟内上传拒绝 ${group.count} 次`,
      suggestedAction: "upload_ban_user",
      eventCount: group.count,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
      evidence: {
        threshold: 5,
        windowMinutes: 10,
        samples: group.evidence,
      },
      fingerprint: buildFingerprint(
        "UPLOAD_REJECTED_BURST",
        group.targetType,
        group.targetValue,
        group.firstSeenAt,
        TEN_MINUTES_MS,
      ),
    });
  }

  for (const group of suspiciousPathByIp.values()) {
    if (group.count < 1) continue;
    generatedAlerts.push({
      alertType: "scanner_activity",
      severity: "high",
      ruleId: "SCANNER_SENSITIVE_PATH",
      targetType: group.targetType,
      targetValue: group.targetValue,
      summary: `疑似敏感路径扫描，命中 ${group.count} 次`,
      suggestedAction: "block_ip",
      eventCount: group.count,
      firstSeenAt: group.firstSeenAt,
      lastSeenAt: group.lastSeenAt,
      evidence: {
        threshold: 1,
        windowMinutes: 10,
        samples: group.evidence,
      },
      fingerprint: buildFingerprint(
        "SCANNER_SENSITIVE_PATH",
        group.targetType,
        group.targetValue,
        group.firstSeenAt,
        TEN_MINUTES_MS,
      ),
    });
  }

  const actionWindowStart = new Date(now.getTime() - THIRTY_MINUTES_MS);
  const recentSensitiveActions = recentActions.filter((item) => {
    if (item.status !== "success") return false;
    if (!item.createdBy) return false;
    const ts = new Date(item.updatedAt).getTime();
    return ts >= actionWindowStart.getTime();
  });
  const devtoolsEventMap = new Map<string, SecurityEventRecord[]>();
  for (const event of events) {
    if (event.eventType !== "security.client.sensitive_action_debug_context") continue;
    if (!event.userId) continue;
    const bucket = devtoolsEventMap.get(event.userId) ?? [];
    bucket.push(event);
    devtoolsEventMap.set(event.userId, bucket);
  }

  for (const action of recentSensitiveActions) {
    const userId = action.createdBy;
    if (!userId) continue;
    const evidenceEvents = devtoolsEventMap.get(userId) ?? [];
    if (evidenceEvents.length === 0) continue;

    const firstSeenAt = new Date(
      evidenceEvents.reduce((min, item) => {
        const ts = new Date(item.createdAt).getTime();
        return Math.min(min, ts);
      }, Number.MAX_SAFE_INTEGER),
    );
    const lastSeenAt = new Date(
      evidenceEvents.reduce((max, item) => {
        const ts = new Date(item.createdAt).getTime();
        return Math.max(max, ts);
      }, 0),
    );

    generatedAlerts.push({
      alertType: "admin_anomaly",
      severity: "high",
      ruleId: "CLIENT_DEVTOOLS_WITH_ACTION",
      targetType: "user",
      targetValue: userId,
      summary: "检测到管理员调试环境下执行敏感动作",
      suggestedAction: "review_admin_action",
      eventCount: evidenceEvents.length,
      firstSeenAt,
      lastSeenAt,
      evidence: {
        action,
        samples: evidenceEvents.slice(0, 20).map((event) => ({
          id: event.id,
          createdAt: event.createdAt,
          metadata: event.metadata,
        })),
      },
      fingerprint: buildFingerprint(
        "CLIENT_DEVTOOLS_WITH_ACTION",
        "user",
        userId,
        firstSeenAt,
        THIRTY_MINUTES_MS,
      ),
    });
  }

  return generatedAlerts;
}

/** Dirty rows, due windows and alert writes commit together; a crash leaves the batch retryable. */
export async function processSecurityRuleBatch(now = new Date()) {
  if (isDemoDataEnabled()) return { events: 0, actions: 0, targets: 0, alerts: 0 };
  return getDb().transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = '5000ms'`);
    const locked = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(867091234) as locked`);
    if (!locked.rows[0]?.locked) return { events: 0, actions: 0, targets: 0, alerts: 0 };
    const pendingEvents = await tx.select().from(securityEvents).where(and(isNull(securityEvents.ruleProcessedAt), lte(securityEvents.createdAt, now)))
      .orderBy(asc(securityEvents.createdAt), asc(securityEvents.id)).limit(500).for("update", { skipLocked: true });
    const pendingActions = await tx.select().from(securityActions).where(and(isNull(securityActions.ruleProcessedAt), lte(securityActions.updatedAt, now)))
      .orderBy(asc(securityActions.updatedAt), asc(securityActions.id)).limit(500).for("update", { skipLocked: true });
    const due = await tx.select().from(securityRuleTargets).where(lte(securityRuleTargets.nextEvaluateAt, now))
      .orderBy(asc(securityRuleTargets.nextEvaluateAt)).limit(500);
    const targets = new Map<string, { key: string; targetType: string; targetValue: string }>();
    const add = (targetType: string, targetValue: string | null) => {
      if (!targetValue) return;
      const key = `${targetType}:${targetValue}`;
      targets.set(key, { key, targetType, targetValue });
    };
    for (const item of due) add(item.targetType, item.targetValue);
    for (const event of pendingEvents) {
      if (event.eventType === "auth.login.failed" || event.eventType === "request.suspicious_path" ||
        SENSITIVE_PATH_PATTERNS.some(pattern => event.path?.toLowerCase().includes(pattern))) add("ip", event.ip);
      if (event.eventType === "security.permission_denied") add(event.userId ? "user" : "ip", event.userId ?? event.ip);
      if (event.eventType === "messaging.rate_limited" && event.source === "app") add("user", event.userId);
      if (event.eventType === "security.upload_rejected" || event.eventType === "security.client.sensitive_action_debug_context") add("user", event.userId);
    }
    for (const action of pendingActions) add("user", action.createdBy);
    let alerts = 0;
    if (targets.size) {
      const ips = [...targets.values()].filter(item => item.targetType === "ip").map(item => item.targetValue);
      const users = [...targets.values()].filter(item => item.targetType === "user").map(item => item.targetValue);
      const eventRows = await tx.select().from(securityEvents).where(and(
        gte(securityEvents.createdAt, new Date(now.getTime() - TEN_MINUTES_MS)), lte(securityEvents.createdAt, now),
        or(ips.length ? inArray(securityEvents.ip, ips) : sql`false`, users.length ? inArray(securityEvents.userId, users) : sql`false`),
      )).orderBy(desc(securityEvents.createdAt), asc(securityEvents.id));
      // Keep the existing latest-200 action correlation contract, independently of event volume.
      const actionRows = users.length ? await tx.select().from(securityActions).orderBy(desc(securityActions.createdAt)).limit(200) : [];
      const events = eventRows.map(mapSecurityEventRow);
      const actions = actionRows.map(mapSecurityActionRow).filter(action => Boolean(action.createdBy && users.includes(action.createdBy)));
      const inputs = buildSecurityAlerts(events, actions, now).filter(input => targets.has(`${input.targetType}:${input.targetValue}`));
      alerts = (await upsertSecurityAlerts(inputs, tx)).length;
      await tx.delete(securityRuleTargets).where(inArray(securityRuleTargets.key, [...targets.keys()]));
      const next: Array<typeof securityRuleTargets.$inferInsert> = [];
      const expiries = new Map<string, number>();
      const expire = (key: string, at: number) => {
        if (targets.has(key)) expiries.set(key, Math.min(expiries.get(key) ?? Infinity, at));
      };
      for (const event of eventRows) {
        const at = event.createdAt.getTime() + TEN_MINUTES_MS + 1;
        expire(`ip:${event.ip}`, at); expire(`user:${event.userId}`, at);
      }
      for (const action of actionRows) if (action.createdBy && action.status === "success" && action.updatedAt.getTime() + THIRTY_MINUTES_MS >= now.getTime()) {
        expire(`user:${action.createdBy}`, action.updatedAt.getTime() + THIRTY_MINUTES_MS + 1);
      }
      for (const target of targets.values()) {
        const nextAt = expiries.get(target.key) ?? Infinity;
        if (Number.isFinite(nextAt)) next.push({ ...target, nextEvaluateAt: new Date(nextAt) });
      }
      if (next.length) await tx.insert(securityRuleTargets).values(next).onConflictDoUpdate({
        target: securityRuleTargets.key, set: { nextEvaluateAt: sql`excluded.next_evaluate_at` },
      });
    }
    if (pendingEvents.length) await tx.update(securityEvents).set({ ruleProcessedAt: now }).where(inArray(securityEvents.id, pendingEvents.map(event => event.id)));
    if (pendingActions.length) await tx.update(securityActions).set({ ruleProcessedAt: now }).where(inArray(securityActions.id, pendingActions.map(action => action.id)));
    return { events: pendingEvents.length, actions: pendingActions.length, targets: targets.size, alerts };
  });
}

const runtime = globalThis as typeof globalThis & { __competitionSecurityRuleProcessor?: ReturnType<typeof setTimeout> };
export function startSecurityRuleProcessor() {
  if (runtime.__competitionSecurityRuleProcessor) return;
  const tick = async () => {
    try { await processSecurityRuleBatch(); }
    catch { console.error("[security-rule-processor] batch failed; persisted work will be retried"); }
    runtime.__competitionSecurityRuleProcessor = setTimeout(() => { void tick(); }, 4000);
    runtime.__competitionSecurityRuleProcessor.unref();
  };
  runtime.__competitionSecurityRuleProcessor = setTimeout(() => { void tick(); }, 4000);
  runtime.__competitionSecurityRuleProcessor.unref();
}
