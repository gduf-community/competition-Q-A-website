import { normalizeCidrInput } from "@/lib/security/ip-utils";

export const securityActionTypes = [
  "allow_ip",
  "block_ip",
  "rate_limit_ip",
  "observe_ip",
  "review_user",
] as const;

export const securityTargetTypes = ["ip", "user"] as const;

export type SecurityActionType = (typeof securityActionTypes)[number];
export type SecurityTargetType = (typeof securityTargetTypes)[number];

export function isCompatibleSecurityActionTarget(
  actionType: SecurityActionType,
  targetType: SecurityTargetType,
) {
  return actionType === "review_user" ? targetType === "user" : targetType === "ip";
}

export function isValidSecurityTargetValue(
  targetType: SecurityTargetType,
  targetValue: string,
) {
  if (targetType === "ip") {
    return Boolean(normalizeCidrInput(targetValue));
  }
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    targetValue,
  );
}
