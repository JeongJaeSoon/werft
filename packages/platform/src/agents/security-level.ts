import type { SecurityLevel } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";

/** Which runtimes above the daemon's or node's default the installation prepared. */
export type InstalledLevels = {
  readonly docker?: boolean;
  readonly standard: boolean;
  readonly highest: boolean;
  /** The level no worker is launched below; unset is `reduced`. */
  readonly lowest?: SecurityLevel;
};

const ORDER: readonly SecurityLevel[] = ["reduced", "standard", "highest"];

/**
 * Refuses a save that moves an agent below the installation's lowest level,
 * or to `highest` where the installation has no runtime for it. `reduced` and
 * `standard` are otherwise accepted: where no standard runtime was prepared
 * the worker launches at `reduced` instead, so the choice is kept. The level
 * the agent already has is never refused. A host that names no levels
 * prepared none.
 */
export function assertLevelAvailable(
  installed: InstalledLevels | undefined,
  level: SecurityLevel,
  current: SecurityLevel,
): void {
  if (level === current) return;
  const lowest = installed?.lowest ?? "reduced";
  if (ORDER.indexOf(level) < ORDER.indexOf(lowest)) {
    throw new SessionServiceError(
      "BAD_REQUEST",
      `security_level: this installation launches no worker below ${lowest}`,
      undefined,
      { field: "security_level", reason_code: "isolation_level_below_lowest" },
    );
  }
  if (level !== "highest" || installed?.highest === true) return;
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
