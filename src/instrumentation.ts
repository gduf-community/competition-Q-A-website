/** Next awaits registration before serving requests in each API process. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { isDatabaseConfigured, isDemoDataEnabled } = await import("@/lib/db/config");
    // Detached runtime probes intentionally have no database. Keep the server
    // bootable without one; a real database request still fails closed.
    if (isDemoDataEnabled() || !isDatabaseConfigured()) return;
    const { observeDatabasePool } = await import("@/lib/db/pool-metrics");
    // Observe the configured lazy pool before any handler can acquire a client.
    observeDatabasePool();
    const { startSecurityRuleProcessor } = await import("@/server/services/security-rule-engine");
    startSecurityRuleProcessor();
    const { startTeamNotificationDelivery } = await import("@/server/services/team-notification-service");
    startTeamNotificationDelivery();
  }
}
