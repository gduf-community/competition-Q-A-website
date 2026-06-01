export interface SecurityEventView {
  id: string;
  source: string;
  eventType: string;
  severity: string;
  ip: string | null;
  userId: string | null;
  method: string | null;
  path: string | null;
  status: number | null;
  userAgent: string | null;
  requestId: string | null;
  origin: string | null;
  referer: string | null;
  ruleId: string | null;
  ruleMessage: string | null;
  metadata: Record<string, unknown>;
  raw: Record<string, unknown>;
  alertId: string | null;
  createdAt: string;
}

export interface SecurityAlertView {
  id: string;
  alertType: string;
  severity: string;
  status: "new" | "ack" | "resolved" | "ignored";
  ruleId: string;
  targetType: string;
  targetValue: string;
  summary: string;
  suggestedAction: string | null;
  eventCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  evidence: Record<string, unknown>;
  fingerprint: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityActionView {
  id: string;
  actionType: string;
  targetType: string;
  targetValue: string;
  sourceAlertId: string | null;
  reason: string;
  status: "pending" | "executing" | "success" | "failed" | "expired" | "rolled_back";
  ttlSeconds: number | null;
  expiresAt: string | null;
  createdBy: string | null;
  approvedBy: string | null;
  executedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityActionReceiptView {
  id: string;
  actionId: string;
  executor: string;
  status: string;
  detail: string | null;
  raw: Record<string, unknown>;
  observedAt: string;
}

export interface SecurityListPayload<TItem> {
  total: number;
  page: number;
  pageSize: number;
  items: TItem[];
}
