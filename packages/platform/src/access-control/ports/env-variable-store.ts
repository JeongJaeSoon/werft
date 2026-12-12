import type { Principal } from "../index.ts";

/** A workspace's own variables (`agentId` null) or one agent's. */
export type EnvVariableScope = { workspaceId: string; agentId: string | null };

export type DeleteEnvVariableInput = {
  principal: Principal;
  scope: EnvVariableScope;
  name: string;
  ifMatch: number;
};

export type DeleteEnvVariableResult =
  | {
      outcome: "deleted";
      /** Agents that received the value. */
      affectedAgents: number;
      /** Sessions not closed yet that copied it at accept. */
      openSessions: number;
      receiptId: string;
    }
  | { outcome: "not_found" }
  | { outcome: "version_mismatch"; current: number };

/**
 * What is left of stored user variables: deleting one, so a value that leaked
 * can still be cleared while the table stays. The delete writes its receipt in
 * the same transaction, and the receipt names the variable and its version,
 * never a value.
 */
export interface EnvVariableStore {
  delete(input: DeleteEnvVariableInput): Promise<DeleteEnvVariableResult>;
}
