import type { EmailPayload } from "./email-provider";
import { EmailMisconfiguredError, resolveResendChannels } from "./email-channel";
import { EmailQuotaExceededError, sendResendEmail } from "./resend-email";
import { getQuotaState } from "./email-quota-state";

// Fixed priority A -> B -> C. Switch channels only on an explicit provider quota
// rejection (the message was definitively NOT accepted). Any ambiguous result
// (timeout, 5xx, lost receipt, cancellation, plain 429, validation/auth rejection)
// stops immediately: a possibly-accepted email is never POSTed to another channel.
export async function sendResendEmailViaChannels(
  payload: EmailPayload,
  confirmation?: { signal: AbortSignal },
  requestSignal?: AbortSignal,
) {
  const channels = resolveResendChannels();
  const quota = getQuotaState();
  const callerSignal = confirmation?.signal ?? requestSignal;
  let lastQuotaError: EmailQuotaExceededError | null = null;

  for (const channel of channels) {
    callerSignal?.throwIfAborted();
    if (await quota.isExhausted(channel.quotaGroup)) continue;
    try {
      return await sendResendEmail(payload, channel, confirmation, requestSignal);
    } catch (error) {
      if (error instanceof EmailQuotaExceededError) {
        lastQuotaError = error;
        // Mark the whole quota group exhausted; same-group channels share the same budget.
        await quota.markExhausted(channel.quotaGroup);
        continue;
      }
      throw error;
    }
  }

  if (lastQuotaError) throw lastQuotaError;
  throw new EmailMisconfiguredError();
}
