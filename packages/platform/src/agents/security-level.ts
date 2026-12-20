import type { SecurityLevel } from "@werft-ai/contracts";
import { SessionServiceError } from "../access-control/index.ts";

/** Which levels above `reduced` the installation prepared a runtime for. */
export type InstalledLevels = {
  readonly standard: boolean;
  readonly highest: boolean;
};

/**
 * Refuses a save that moves an agent to a level the installation has not
 * prepared. The level the agent already has is never refused, so an agent on
 * the default `standard` still saves its other fields where no runtime was
 * prepared. A host that names no levels prepared none.
 */
export function assertLevelAvailable(
  installed: InstalledLevels | undefined,
  level: SecurityLevel,
  current: SecurityLevel,
): void {
  if (level === current || level === "reduced" || installed?.[level] === true) {
    return;
  }
  throw new SessionServiceError(
    "BAD_REQUEST",
    `security_level: this installation has no runtime prepared for ${level} workers`,
    undefined,
    { field: "security_level", reason_code: "isolation_level_unavailable" },
  );
}
