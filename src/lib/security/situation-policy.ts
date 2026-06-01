import type { AccessPolicyConfig, SituationRiskLevel } from "@/server/repositories/security-situation-repository";

export interface AccessDecisionInput {
  province: string | null;
  isWhitelisted: boolean;
  isAdmin: boolean;
  isLocalIp: boolean;
  policy: AccessPolicyConfig;
}

export interface AccessDecisionResult {
  allowed: boolean;
  riskLevel: SituationRiskLevel;
  reason: string;
}

function provinceMatched(allowProvinces: string[], province: string | null) {
  if (!province) return false;
  return allowProvinces.some((item) => {
    if (!item) return false;
    return province.includes(item) || item.includes(province);
  });
}

export function evaluateSituationAccessDecision(
  input: AccessDecisionInput,
): AccessDecisionResult {
  const isProvinceAllowed = provinceMatched(input.policy.allowProvinces, input.province);

  if (input.isLocalIp && input.policy.allowLocalhost) {
    return {
      allowed: true,
      riskLevel: "low",
      reason: "local_environment_allow",
    };
  }

  if (input.isAdmin && input.policy.adminBypass) {
    return {
      allowed: true,
      riskLevel: "medium",
      reason: "admin_bypass_allow",
    };
  }

  if (isProvinceAllowed) {
    return {
      allowed: true,
      riskLevel: "low",
      reason: "province_allow",
    };
  }

  if (input.isWhitelisted && input.policy.allowWhitelist) {
    return {
      allowed: true,
      riskLevel: "medium",
      reason: "ip_whitelist_allow",
    };
  }

  if (!input.province && !input.policy.blockUnknownRegion) {
    return {
      allowed: true,
      riskLevel: "medium",
      reason: "unknown_region_allow",
    };
  }

  return {
    allowed: false,
    riskLevel: "high",
    reason: input.province ? "province_blocked" : "unknown_region_blocked",
  };
}
