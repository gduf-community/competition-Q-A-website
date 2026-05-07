const TIMING_DISABLED_VALUES = new Set(["0", "false", "no", "off"]);

function isServerTimingEnabled() {
  const raw = process.env.SERVER_TIMING_LOG_ENABLED?.trim().toLowerCase();
  if (!raw) {
    return true;
  }
  return !TIMING_DISABLED_VALUES.has(raw);
}

function formatDuration(start: number) {
  return `${(performance.now() - start).toFixed(1)}ms`;
}

export async function timed<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!isServerTimingEnabled()) {
    return fn();
  }

  const start = performance.now();

  try {
    return await fn();
  } finally {
    console.log(`[timing] ${label} ${formatDuration(start)}`);
  }
}

export function createTotalTimer(label: string) {
  if (!isServerTimingEnabled()) {
    return () => undefined;
  }

  const start = performance.now();

  return () => {
    console.log(`[timing] ${label} ${formatDuration(start)}`);
  };
}
