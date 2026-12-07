import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** The skills, by name, an agent created from now on starts with. */
export interface SkillDefaultInstallStore {
  names(workspaceId: string): Promise<Set<string>>;
  /**
   * Sets whether an agent created from now on starts with the skill, with a
   * receipt of before and after; `receiptId` is null when nothing changed.
   * Agents that exist are not touched. `not_found` when no version has the
   * name.
   */
  set(input: {
    workspaceId: string;
    name: string;
    defaultInstall: boolean;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<
    | { outcome: "saved"; receiptId: string | null }
    | { outcome: "not_found" | "actor_inactive" | "outranked" }
  >;
}
