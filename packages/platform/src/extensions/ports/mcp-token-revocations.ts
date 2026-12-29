import type {
  WorkspaceMcpRecordNetwork,
  WorkspaceMcpRevocation,
} from "./workspace-mcp-store.ts";

/** One try at telling a service to revoke a token, its lease begun. */
export type McpTokenRevocationTry = {
  id: string;
  /** Which try this is; its outcome is dropped once a later one began. */
  attempt: number;
  server: { id: string; url: string; network: WorkspaceMcpRecordNetwork };
  revocation: WorkspaceMcpRevocation;
};

/** `later`: the service could not be asked now. `refused`: it will not. */
export type McpTokenRevocationOutcome = "revoked" | "later" | "refused";

export interface McpTokenRevocationStore {
  /**
   * The next token due, or `id` if it is: one another live connection is to
   * the same account with is dropped untold, and one whose time is up is given
   * up, each with its receipt. Null when none is due.
   */
  claim(id?: string): Promise<McpTokenRevocationTry | null>;
  settle(
    tried: McpTokenRevocationTry,
    outcome: McpTokenRevocationOutcome,
  ): Promise<void>;
}
