import { sendResendEmail } from "./resend-email";
import { sendZeaburEmail } from "./zeabur-email";

export interface EmailPayload {
  to: string[];
  subject: string;
  html: string;
  text: string;
}

// Explicit selection only: quota/network failures must never trigger another send.
export async function sendEmail(payload: EmailPayload, confirmation?: { signal: AbortSignal }, signal?: AbortSignal) {
  const provider = process.env.EMAIL_PROVIDER?.trim() || "zeabur";
  if (provider === "zeabur") return sendZeaburEmail(payload, confirmation);
  if (provider === "resend") return sendResendEmail(payload, confirmation, signal);
  throw new Error("Unsupported EMAIL_PROVIDER");
}
