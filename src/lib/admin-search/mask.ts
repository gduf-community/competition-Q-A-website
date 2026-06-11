// 脱敏函数 — 服务端返回层使用

export function maskEmail(email: string | null): string | null {
  if (!email) return null;

  const atIndex = email.indexOf("@");
  if (atIndex <= 0) return "***";

  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex);

  if (local.length <= 1) {
    return `${local[0]}***${domain}`;
  }
  if (local.length <= 3) {
    return `${local.slice(0, 1)}***${domain}`;
  }
  return `${local.slice(0, 2)}***${domain}`;
}

export function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  return phone.replace(/^(\d{3})\d{4}(\d{4})$/, "$1****$2");
}

export function maskIp(ip: string | null): string | null {
  if (!ip) return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return "***";
  return `${parts[0]}.${parts[1]}.*.*`;
}

export function maskStudentNo(no: string | null): string | null {
  if (!no) return null;
  if (no.length <= 4) return "****";
  return `${no.slice(0, 2)}****${no.slice(-2)}`;
}

// 搜索关键词脱敏（用于日志）
export function maskKeyword(keyword: string, keywordType: string): string {
  if (keywordType === "email_exact") return maskEmail(keyword) ?? "***";
  if (keywordType === "phone_exact") return maskPhone(keyword) ?? "***";
  if (keywordType === "ip_exact") return maskIp(keyword) ?? "***";
  if (keyword.length > 30) return keyword.slice(0, 30) + "...";
  return keyword;
}
