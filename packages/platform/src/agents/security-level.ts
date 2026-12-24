import type {
  SecurityLevel,
  UnavailableSecurityLevel,
} from "@werft-ai/contracts";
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
 * The levels the installation moves no agent to: those below its lowest, and
 * `highest` where it has no runtime for it. `reduced` and `standard` are
 * otherwise a choice: where no standard runtime was prepared the worker
 * launches at `reduced` instead, so the choice is kept. A host that names no
 * levels prepared none.
 */
export function unavailableLevels(
  installed: InstalledLevels | undefined,
): UnavailableSecurityLevel[] {
  const lowest = ORDER.indexOf(installed?.lowest ?? "reduced");
  return ORDER.flatMap((level, order): UnavailableSecurityLevel[] => {
    if (order < lowest)
      return [{ level, reason: "isolation_level_below_lowest" }];
    if (level === "highest" && installed?.highest !== true)
      return [{ level, reason: "isolation_level_unavailable" }];
    return [];
  });
}

/**
 * Refuses a save that moves an agent to one of `unavailableLevels`. The level
 * the agent already has is never refused.
 */
export function assertLevelAvailable(
  installed: InstalledLevels | undefined,
  level: SecurityLevel,
  current: SecurityLevel,
): void {
  if (level === current) return;
  const refused = unavailableLevels(installed).find(
    (unavailable) => unavailable.level === level,
  );
  if (!refused) return;
  throw new SessionServiceError(
    "BAD_REQUEST",
    refused.reason === "isolation_level_below_lowest"
      ? `security_level: this installation launches no worker below ${installed?.lowest}`
      : `security_level: this installation has no runtime prepared for ${level} workers`,
    undefined,
    { field: "security_level", reason_code: refused.reason },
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
