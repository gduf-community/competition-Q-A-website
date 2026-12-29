export function messagingFlags() {
  const enabled = process.env.MESSAGING_ENABLED === "true";
  return {
    enabled, readOnly: enabled && process.env.MESSAGING_READ_ONLY === "true",
    team: enabled && process.env.MESSAGING_TEAM_ENABLED === "true",
    registration: enabled && process.env.MESSAGING_REGISTRATION_ENABLED === "true",
    admin: enabled && process.env.MESSAGING_ADMIN_ENABLED === "true",
    site: enabled && process.env.MESSAGING_SITE_ENABLED === "true",
  };
}
