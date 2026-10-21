import { and, eq } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { authVerificationTokens } from "@/lib/db/schema";
import { EmailConfirmationUnconfirmedError } from "@/lib/server/email/zeabur-email";
import { sendEmail } from "@/lib/server/email/email-provider";

interface EmailCodeMessageInput {
  title: string;
  intro: string;
  code: string;
  expireMinutes: number;
}

interface PersistAndSendEmailCodeInput extends EmailCodeMessageInput {
  email: string;
  identifier: string;
  tokenHash: string;
  expiresAt: Date;
  subject: string;
  signal?: AbortSignal;
  confirmation?: { signal: AbortSignal; onStarted: () => void };
}

function buildEmailCodeHtml(input: EmailCodeMessageInput) {
  return `
<div style="font-family:Arial,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.6;color:#111;">
  <h2 style="margin:0 0 12px;">${input.title}</h2>
  <p>${input.intro}</p>
  <p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:12px 0;">${input.code}</p>
  <p>验证码 <strong>${input.expireMinutes} 分钟</strong>内有效。如非本人操作，请忽略此邮件。</p>
</div>`;
}

function buildEmailCodeText(input: EmailCodeMessageInput) {
  return [
    input.title,
    input.intro,
    input.code,
    `验证码 ${input.expireMinutes} 分钟内有效。`,
    "如非本人操作，请忽略此邮件。",
  ].join("\n");
}

export async function persistAndSendEmailCode(
  input: PersistAndSendEmailCodeInput,
) {
  const db = getDb();

  (input.confirmation?.signal ?? input.signal)?.throwIfAborted();
  await db
    .delete(authVerificationTokens)
    .where(eq(authVerificationTokens.identifier, input.identifier));

  (input.confirmation?.signal ?? input.signal)?.throwIfAborted();
  await db.insert(authVerificationTokens).values({
    identifier: input.identifier,
    token: input.tokenHash,
    expires: input.expiresAt,
  });

  try {
    (input.confirmation?.signal ?? input.signal)?.throwIfAborted();
    input.confirmation?.onStarted();
    await sendEmail({
      to: [input.email],
      subject: input.subject,
      html: buildEmailCodeHtml(input),
      text: buildEmailCodeText(input),
    }, input.confirmation, input.signal);
  } catch (error) {
    // Uncertain confirmation is not a rejection; preserve the accepted code and original expiry.
    if (error instanceof EmailConfirmationUnconfirmedError) throw error;
    await db
      .delete(authVerificationTokens)
      .where(and(eq(authVerificationTokens.identifier, input.identifier),
        eq(authVerificationTokens.token, input.tokenHash)));
    throw error;
  }
}
