import type { ReceiptActor, ReceiptStatus } from "@werft-ai/contracts";
import type { WorkspaceMcpToolBlocker } from "../../catalog/index.ts";

/**
 * Why a remote MCP exchange was refused for the agent's credential. Every
 * one is a CREDENTIAL_UNBOUND receipt; the reason tells them apart. Only
 * `catalog_moved` is written now that the installation catalog MCP is
 * retired; the others name receipts written before.
 */
export type McpRefusalReason =
  | "credential_unbound"
  | "workspace_not_allowed"
  | "catalog_moved";

/** What the retired catalog server's route is judged on, read fresh for every exchange. */
export type McpSessionState = {
  ownerId: string;
  agentId: string;
  releaseId: string;
  /**
   * The retired catalog server a claim gave the session
   * (`claimedCatalogServer`: the session's start, else its release).
   */
  server: string | null;
  /** The turn the attempt is running, by its public id; null between turns. */
  turnId: string | null;
  /** Who started the session, as its receipts name them, with the agent. */
  actor: ReceiptActor | null;
};

/** The routine and run whose work an exchange is, as its receipt names them. */
export type McpRoutine = { routine_id: string; routine_run_id: string };

/** A refusal's receipt; `Result` is what it says of the exchange. */
export type RefusalRecord<Result> = {
  id: string;
  /** The error code the receipt and the refusal carry. */
  code: "CREDENTIAL_UNBOUND" | "FORBIDDEN";
  ownerId: string;
  sessionId: string;
  turnId: string | null;
  /** `unknown` when an exchange already under way was cut. */
  status: Extract<ReceiptStatus, "failed" | "unknown">;
  actor: ReceiptActor | null;
  result: Result;
  message: string;
};

/** A refusal that may be of a routine's work. */
export type RoutineRefusalRecord<Result> = RefusalRecord<
  Result & Partial<McpRoutine>
>;

export type McpRefusalRecord = RefusalRecord<{
  attempt_id: string;
  agent_id: string;
  release_id: string;
  server_id: string;
  reason: McpRefusalReason;
}>;

/**
 * Why a server's own rule or setting refused an exchange: a FORBIDDEN
 * receipt, the same for a built-in server and a workspace one.
 */
export type McpCallRefusalReason =
  // The JSON-RPC method is not one the server's rule routes.
  | "method_not_routed"
  // A `tools/call` names a tool the server's rule does not list.
  | "tool_not_allowed"
  // The agent's switch for the built-in server is off.
  | "server_off"
  // The session names no one who started it, for the call to act as.
  | "no_actor"
  // It would make a file in Google where none is to go (`DocumentGate`).
  | "document_place"
  // The one receipt standing for a turn's refusals past its cap.
  | "more_refusals";

/** Names the tool a `tools/call` asked for, never its arguments or answer. */
export type McpCallRefusalRecord = RoutineRefusalRecord<{
  attempt_id: string;
  agent_id: string;
  release_id: string;
  server_id: string;
  reason: McpCallRefusalReason;
  tool?: string;
  /** Who the workspace's tool rules name for a refused tool. */
  blocked_by?: WorkspaceMcpToolBlocker;
}>;

/**
 * The id of the receipt that names a refusal. A store that does not cap
 * resolves nothing: the record's own id names it.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: a store without a cap returns nothing, as the test fakes do.
export type RefusalReceiptId = string | void;

/**
 * At most `limit` refusals of one turn get a receipt of their own; each one
 * past it is named by the turn's one `summary` receipt.
 */
export type McpRefusalCap = {
  limit: number;
  summary: McpCallRefusalRecord;
};

/** The reads behind a retired catalog server's refusal, and its receipts. */
export interface McpEgressStore {
  /** Null when the session pins no agent release. */
  sessionState(input: {
    sessionId: string;
    attemptId: string;
  }): Promise<McpSessionState | null>;
  /**
   * In its own transaction, after the refusal was decided: a receipt that
   * cannot be written must not turn the refusal into an outage. The same
   * id twice is one receipt. Resolves the id of the receipt that names the
   * refusal: under `cap`, the summary's once the turn is full.
   */
  recordRefusal(
    record: McpRefusalRecord | McpCallRefusalRecord,
    cap?: McpRefusalCap,
  ): Promise<RefusalReceiptId>;
}
