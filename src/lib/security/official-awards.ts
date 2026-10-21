import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { OfficialAwardError } from "@/lib/contracts/official-awards";

function key(purpose: string) {
  const raw = process.env.OFFICIAL_AWARDS_ENCRYPTION_KEY;
  if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new OfficialAwardError("AWARD_KEY_UNAVAILABLE", 503, "获奖数据加密服务暂不可用。");
  return createHmac("sha256", Buffer.from(raw, "hex")).update(`official-awards-v1:${purpose}`).digest();
}
export function encryptAwardSource(raw: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key("raw"), iv);
  const bytes = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), bytes].map(v => v.toString("base64url")).join(".");
}
export function decryptAwardSource(raw: string) {
  const [iv, tag, bytes] = raw.split(".").map(v => Buffer.from(v, "base64url"));
  const cipher = createDecipheriv("aes-256-gcm", key("raw"), iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("utf8");
}
export function awardStudentNoHmac(schoolCode: string, studentNo: string) {
  return createHmac("sha256", key("identity")).update(JSON.stringify([schoolCode.normalize("NFC").trim(), studentNo.normalize("NFC").trim()])).digest("hex");
}
