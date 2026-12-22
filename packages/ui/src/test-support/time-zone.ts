/**
 * Runs `run` as a reader in `zone` would see it, then puts the run's zone
 * back, also when `run` throws or its promise rejects.
 */
export async function inTimeZone<T>(
  zone: string,
  run: () => T | Promise<T>,
): Promise<T> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}
