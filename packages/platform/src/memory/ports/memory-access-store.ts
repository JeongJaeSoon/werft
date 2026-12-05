import type { MemoryAccess, WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/policy.ts";

export type SetAgentMemoryAccessResult =
  /** receiptId is null when the value was already the one asked for. */
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "above_ceiling"; ceiling: MemoryAccess }
  | { outcome: "not_found" | "actor_inactive" | "outranked" };

export type SetMemoryCeilingResult =
  | { outcome: "saved"; receiptId: string | null }
  | { outcome: "actor_inactive" };

export interface MemoryAccessStore {
  /** Null when the workspace has no such agent. */
  agentAccess(
    workspaceId: string,
    agentId: string,
  ): Promise<{ memoryAccess: MemoryAccess; ceiling: MemoryAccess } | null>;
  ceiling(workspaceId: string): Promise<MemoryAccess>;
  /**
   * Under the agent row's lock, with the acting person's right read again,
   * refuses a value above the workspace ceiling; a change writes its
   * `set_agent_memory_access` receipt in the same transaction.
   */
  setAgentAccess(input: {
    workspaceId: string;
    agentId: string;
    access: MemoryAccess;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
  }): Promise<SetAgentMemoryAccessResult>;
  /**
   * `actor_inactive` when `actorUserId` is no longer an active admin of the
   * workspace when the write commits. A change writes its
   * `set_memory_ceiling` receipt in the same transaction.
   */
  setCeiling(input: {
    workspaceId: string;
    actorUserId: string;
    principal: Principal;
    ceiling: MemoryAccess;
  }): Promise<SetMemoryCeilingResult>;
}
