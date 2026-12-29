import type {
  AccessPolicyConfig,
  AccessLogRecord,
  IpWhitelistEntryRecord,
  AccessPolicyRecord,
} from "@/lib/security/types";
export const POLICY_TYPE = "regional_access_control";

export const defaultAccessPolicyConfig: AccessPolicyConfig = {
  allowProvinces: ["广东省"],
  allowWhitelist: true,
  blockUnknownRegion: true,
  adminBypass: true,
  allowLocalhost: true,
};

export const memoryState = {
  sequence: 1,
  accessLogs: [] as AccessLogRecord[],
  whitelist: [] as IpWhitelistEntryRecord[],
  policy: {
    id: 1,
    name: "广东省访问策略",
    policyType: POLICY_TYPE,
    enabled: true,
    config: defaultAccessPolicyConfig,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as AccessPolicyRecord,
};
