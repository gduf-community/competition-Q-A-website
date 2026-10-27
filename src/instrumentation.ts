/** Next awaits registration before serving requests in each API process. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { observeDatabasePool } = await import("@/lib/db/pool-metrics");
    // Create and observe the lazy pool before any route can acquire a client.
    observeDatabasePool();
  }
}
