const DEFAULT_ZEABUR_EMAIL_ENDPOINT = "https://api.zeabur.com/api/v1/zsend/emails";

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

export async function sendZeaburEmail(payload: ZeaburEmailPayload) {
  const config = resolveZeaburEmailConfig();
  const response = await fetch(config.endpoint, {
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

  return responseData;
}
