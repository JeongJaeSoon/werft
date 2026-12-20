import type { SecurityLevel } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";

/** Which runtimes above the daemon's or node's default the installation prepared. */
export type InstalledLevels = {
  readonly standard: boolean;
  readonly highest: boolean;
};

/**
 * Refuses a save that moves an agent to `highest` where the installation has
 * no runtime for it. `reduced` and `standard` are always accepted: where no
 * standard runtime was prepared the worker launches at `reduced` instead, so
 * the choice is kept. The level the agent already has is never refused. A host
 * that names no levels prepared none.
 */
export function assertLevelAvailable(
  installed: InstalledLevels | undefined,
  level: SecurityLevel,
  current: SecurityLevel,
): void {
  if (level !== "highest" || level === current || installed?.highest === true) {
    return;
  }
  throw new SessionServiceError(
    "BAD_REQUEST",
    `security_level: this installation has no runtime prepared for ${level} workers`,
    undefined,
    { field: "security_level", reason_code: "isolation_level_unavailable" },
  );
}

/**
 * The store fields that save `level`. The store judges it again against the
 * level of the row it locked, so a save that raced another is judged by what
 * it overwrites, not by what was read before.
 */
export function securityLevelFields(
  installed: (() => InstalledLevels) | undefined,
  level: SecurityLevel | undefined,
) {
  if (level === undefined) return {};
  return {
    securityLevel: level,
    checkSecurityLevel: (current: SecurityLevel) =>
      assertLevelAvailable(installed?.(), level, current),
  };
}
