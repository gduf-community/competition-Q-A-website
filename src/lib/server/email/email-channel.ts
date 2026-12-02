export interface EmailChannel {
  id: string;
  provider: "resend";
  apiKey: string;
  from: string;
  priority: number;
  quotaGroup: string;
  enabled: boolean;
}

export class EmailMisconfiguredError extends Error {
  constructor(message = "Resend email configuration missing") {
    super(message);
    this.name = "EmailMisconfiguredError";
  }
}

// All channels default to one quota group: Resend quota is per team/account, not per
// domain. Only an operator-confirmed independent group grants additional capacity.
const DEFAULT_QUOTA_GROUP = "resend-default";

function readChannel(
  id: string,
  priority: number,
  apiKey: string | undefined,
  from: string | undefined,
  quotaGroup: string | undefined,
): EmailChannel | null {
  const key = apiKey?.trim();
  const sender = from?.trim();
  if (!key && !sender) return null;
  if (!key || !sender) {
    console.warn(`[email-channel] ${id} is partially configured (missing ${key ? "from" : "apiKey"}); skipping.`);
    return null;
  }
  return {
    id,
    provider: "resend",
    apiKey: key,
    from: sender,
    priority,
    quotaGroup: quotaGroup?.trim() || DEFAULT_QUOTA_GROUP,
    enabled: true,
  };
}

// Resolved lazily at send time, never at import: boot must not depend on email config.
export function resolveResendChannels(): EmailChannel[] {
  const channels = [
    readChannel("resend-a", 0, process.env.RESEND_API_KEY, process.env.RESEND_EMAIL_FROM, process.env.RESEND_QUOTA_GROUP_A),
    readChannel("resend-b", 1, process.env.RESEND_API_KEY_B, process.env.RESEND_EMAIL_FROM_B, process.env.RESEND_QUOTA_GROUP_B),
    readChannel("resend-c", 2, process.env.RESEND_API_KEY_C, process.env.RESEND_EMAIL_FROM_C, process.env.RESEND_QUOTA_GROUP_C),
  ].filter((channel): channel is EmailChannel => channel !== null && channel.enabled);

  if (channels.length === 0) {
    throw new EmailMisconfiguredError();
  }

  return channels.sort((a, b) => a.priority - b.priority);
}
