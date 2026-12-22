// The ranges of the execution settings form's typed values that are no plain
// number, and their parsers.

/** 0 archives nothing; otherwise a whole number of days in this range. */
export const ARCHIVE_DAYS = {
  env: "SESSION_ARCHIVE_AFTER_DAYS",
  min: 30,
  max: 3650,
} as const;
export const ARCHIVE_DRY_RUN_ENV = "SESSION_ARCHIVE_DRY_RUN";

/** 0 cleans nothing up; otherwise a whole number of days in this range. */
export const CLEANUP_DAYS = { min: 30, max: 3650 } as const;

/** Whole days: 0, or in the range; else null. */
function daysOf(
  range: { readonly min: number; readonly max: number },
  text: string,
): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return days === 0 || (days >= range.min && days <= range.max) ? days : null;
}

export const archiveDaysOf = (text: string) => daysOf(ARCHIVE_DAYS, text);
export const cleanupDaysOf = (text: string) => daysOf(CLEANUP_DAYS, text);

export const REDIRECTS_ENV = "EGRESS_PACKAGES_REDIRECT_ALLOWLIST";
export const REDIRECT_HOSTS_MAX = 256;
const HOST_PORT =
  /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?):(\d{1,5})$/;

/** The hosts, one `host:port` a line (or comma), blanks dropped; else null. */
export function redirectHostsOf(text: string): string[] | null {
  const hosts = text.split(/[\s,]+/).filter((entry) => entry !== "");
  if (hosts.length > REDIRECT_HOSTS_MAX) return null;
  const valid = hosts.every((entry) => {
    const port = Number(HOST_PORT.exec(entry)?.[1] ?? 0);
    return port >= 1 && port <= 65_535;
  });
  return valid ? hosts : null;
}
