const DEFAULT_ZEABUR_EMAIL_ENDPOINT = "https://api.zeabur.com/api/v1/zsend/emails";

export class EmailConfirmationUnconfirmedError extends Error {
  constructor() { super("Email confirmation unavailable after acceptance"); }
}

class EmailConfirmationFailedError extends Error {}

interface ZeaburEmailPayload {
  to: string[];
  subject: string;
  html: string;
  text: string;
}

interface ZeaburEmailResponse {
  [key: string]: unknown;
}

function resolveZeaburEmailConfig() {
  const apiKey = process.env.ZEABUR_EMAIL_API_KEY?.trim();
  const from = process.env.ZEABUR_EMAIL_FROM?.trim();
  const endpoint =
    process.env.ZEABUR_EMAIL_ENDPOINT?.trim() || DEFAULT_ZEABUR_EMAIL_ENDPOINT;

  if (!apiKey) {
    throw new Error("ZEABUR_EMAIL_API_KEY 未配置");
  }
  if (!from) {
    throw new Error("ZEABUR_EMAIL_FROM 未配置");
  }

  return {
    apiKey,
    from,
    endpoint,
  };
}

export async function sendZeaburEmail(payload: ZeaburEmailPayload, confirmation?: { signal: AbortSignal }) {
  const config = resolveZeaburEmailConfig();
  const response = await fetch(config.endpoint, {
    signal: confirmation?.signal,
    redirect: "error",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      from: config.from,
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    }),
    cache: "no-store",
  });

  let responseData: ZeaburEmailResponse | null = null;
  try {
    responseData = (await response.json()) as ZeaburEmailResponse;
  } catch {
    responseData = null;
  }

  if (!response.ok) {
    const detail =
      responseData && typeof responseData.message === "string"
        ? responseData.message
        : `HTTP ${response.status}`;
    throw new Error(`Zeabur 邮件发送失败：${detail}`);
  }

  if (confirmation) {
    await confirmZeaburEmail(responseData, config, confirmation.signal);
  }
  return responseData;
}

// A send receipt is only acceptance. Confirm provider sent/delivered, never promise inbox delivery.
async function confirmZeaburEmail(receipt: ZeaburEmailResponse | null,
  config: ReturnType<typeof resolveZeaburEmailConfig>, signal: AbortSignal) {
  const id = receipt?.id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid email receipt");
  try {
    let state = receipt?.status;
    while (true) {
      if (state === "sent" || state === "delivered") return;
      if (state === "bounced" || state === "complained") {
        throw new EmailConfirmationFailedError("Email delivery failed");
      }
      signal.throwIfAborted();
      if (state !== "pending") throw new EmailConfirmationUnconfirmedError();
      await new Promise<void>((resolve, reject) => {
        const abort = () => { clearTimeout(timer); reject(signal.reason); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 500);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      // Same configured collection endpoint and credential, never a URL supplied by the provider.
      const response = await fetch(`${config.endpoint.replace(/\/$/, "")}/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${config.apiKey}` }, signal, redirect: "error", cache: "no-store",
      });
      if (!response.ok) throw new EmailConfirmationUnconfirmedError();
      const result = await response.json() as ZeaburEmailResponse;
      if (result?.id !== id) throw new EmailConfirmationUnconfirmedError();
      state = result.status;
    }
  } catch (error) {
    if (error instanceof EmailConfirmationFailedError) throw error;
    // A valid send receipt already exists: inability to confirm is not rejection.
    throw new EmailConfirmationUnconfirmedError();
  }
}
