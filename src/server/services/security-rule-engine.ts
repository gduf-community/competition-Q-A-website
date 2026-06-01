import {
  listRecentSecurityEvents,
  listSecurityActions,
  upsertSecurityAlert,
  type SecurityAlertRecord,
  type SecurityEventRecord,
} from "@/server/repositories/security-repository";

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

export async function runSecurityRuleEngine(now = new Date()) {
  const eventWindowStart = new Date(now.getTime() - TEN_MINUTES_MS);
  const events = await listRecentSecurityEvents(eventWindowStart);
  const generatedAlerts: SecurityAlertRecord[] = [];

  const loginFailByIp = new Map<string, GroupAggregate>();
  const permissionDeniedByUserOrIp = new Map<string, GroupAggregate>();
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
    const alert = await upsertSecurityAlert({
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
    generatedAlerts.push(alert);
  }

  for (const group of permissionDeniedByUserOrIp.values()) {
    if (group.count < 10) continue;
    const alert = await upsertSecurityAlert({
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
    generatedAlerts.push(alert);
  }

  for (const group of uploadRejectedByUser.values()) {
    if (group.count < 5) continue;
    const alert = await upsertSecurityAlert({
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
    generatedAlerts.push(alert);
  }

  for (const group of suspiciousPathByIp.values()) {
    if (group.count < 1) continue;
    const alert = await upsertSecurityAlert({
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
    generatedAlerts.push(alert);
  }

  const actionWindowStart = new Date(now.getTime() - THIRTY_MINUTES_MS);
  const recentActions = await listSecurityActions({ page: 1, pageSize: 200 });
  const recentSensitiveActions = recentActions.items.filter((item) => {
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

    const alert = await upsertSecurityAlert({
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
    generatedAlerts.push(alert);
  }

  return generatedAlerts;
}
