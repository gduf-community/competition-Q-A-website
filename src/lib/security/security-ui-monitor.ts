"use client";

interface SecurityUiIssueInput {
  eventType: string;
  summary: string;
  severity?: "low" | "medium" | "high" | "critical";
  metadata?: Record<string, unknown>;
}

export function getFriendlyUiMessage(actionLabel: string) {
  return `${actionLabel}未完成，系统已记录事件，请稍后重试。`;
}

export async function reportSecurityUiIssue(input: SecurityUiIssueInput) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    await fetch("/api/security/events/server", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source: "client",
        eventType: input.eventType,
        severity: input.severity ?? "medium",
        path: window.location.pathname,
        ruleMessage: input.summary,
        metadata: {
          summary: input.summary,
          ...input.metadata,
        },
      }),
    });
  } catch {
    // Ignore reporting failures to avoid secondary noise in the client.
  }
}
