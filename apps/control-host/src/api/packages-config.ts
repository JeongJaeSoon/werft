/** The wait a public registry's new release gets unless the operator sets one. */
export const DEFAULT_PACKAGES_MIN_RELEASE_AGE_DAYS = 7;

/**
 * How many days old a public registry's release must be before a session
 * can install it; 0 turns the wait off.
 */
export function packagesMinReleaseAgeDaysFromEnv(
  env: Record<string, string | undefined>,
): number {
  const value = env.PACKAGES_MIN_RELEASE_AGE_DAYS?.trim();
  if (value === undefined || value === "") {
    return DEFAULT_PACKAGES_MIN_RELEASE_AGE_DAYS;
  }
  if (!/^\d{1,4}$/.test(value) || Number(value) > 3650) {
    throw new Error(
      "PACKAGES_MIN_RELEASE_AGE_DAYS must be a whole number of days from 0 (no wait) to 3650",
    );
  }
  return Number(value);
}
