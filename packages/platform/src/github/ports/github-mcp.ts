import type {
  AgentGitHubSettings,
  GitHubCeiling,
  GitHubPolicySource,
  ReceiptActor,
} from "@werft-ai/contracts";
import type { SharedToolsRefusal } from "../../access-control/index.ts";
import type { AttemptRequesterRefusal } from "../../workers/index.ts";

/** What the built-in `github` MCP server is judged on, read for every exchange. */
export type GitHubMcpSessionState = {
  ownerId: string;
  agentId: string;
  releaseId: string;
  source: GitHubPolicySource;
  /**
   * `effectiveGitHubPolicy`'s settings. Null when there are none to read,
   * or none this image can: the server then serves nothing.
   */
  github: AgentGitHubSettings | null;
  /** `agents.github_enabled` now. */
  enabled: boolean;
  /**
   * The workspace's feature ceiling now, so a refusal can say where a switch
   * is off. Absent: not read.
   */
  ceiling?: GitHubCeiling;
  /**
   * Who an MCP call of the attempt's running turn acts as, for the release's
   * agent, judged by the input that caused the turn. A routine's turn acts as
   * the routine's installation, in a person's thread too. Any other turn acts
   * as the credential that created the session; a session a routine of the
   * same agent opened names no person, so there a turn a person sent acts as
   * that person and any other input as the routine's installation. The agent's
   * own turn follows the input before it. Null when none applies.
   */
  actor: ReceiptActor | null;
  /**
   * The attempt ran a turn of a look-around routine, which only reads: a
   * tool that writes to GitHub, at once or by a push, is refused.
   */
  readsOnly: boolean;
  /** A routine that updates a repository's packages ran here: no merge tool. */
  neverMerges: boolean;
  /** No person asked for the turn: a merge is refused in it. */
  unasked?: boolean;
  /**
   * What `attemptRequesterRefusal` says of a call made now: why the attempt
   * may not use the GitHub tools for who asked for its turns, or null.
   */
  requesterRefusal: AttemptRequesterRefusal | null;
  /** The running turn's public id as this was read; null between turns. */
  turnId: string | null;
};

/**
 * What lets a call a person must approve run (`spendApproval`): none needed,
 * a one-time allow spent on it, or the allows kept for the session that cover
 * it, each still to be judged on who gave it. `unconfirmed`: only allows of
 * this call whose card did not show this input.
 */
export type CallApproval =
  | { kind: "not_needed" }
  | { kind: "spent"; ownerScope: string; allow: GivenAllow }
  | { kind: "kept"; ownerScope: string; allows: GivenAllow[] }
  | { kind: "unconfirmed" }
  | { kind: "none" };

/** An allow on record, and the subject of the person who gave it. */
export type GivenAllow = { requestId: string; subject: unknown };

export interface GitHubMcpStore {
  /**
   * The approval a call of the attempt's running turn runs on, read from the
   * server's records alone; a one-time allow it finds is spent here.
   */
  spendApproval(input: {
    sessionId: string;
    attemptId: string;
    /** The engine's name for it, `mcp__github__<tool>`. */
    tool: string;
    /** `approvalInputHash` of that name and the call's arguments. */
    inputHash: string;
    /** The same of the arguments as a card shows them; null: no card can. */
    shownHash: string | null;
  }): Promise<CallApproval>;
  /** Null when the session pins no agent release. */
  sessionState(
    sessionId: string,
    attemptId: string,
  ): Promise<GitHubMcpSessionState | null>;
  /**
   * The record a tool that writes to GitHub at once leaves before GitHub is
   * called: a `call_mcp` receipt naming the attempt's running turn. Written
   * only while the attempt still holds its fence and lease, judged under the
   * session and attempt row locks a fence takes, so nothing is recorded, or
   * sent, after the attempt is fenced out.
   */
  recordToolCall(input: GitHubToolCallRecord): Promise<GitHubToolCallOutcome>;
  /**
   * The failed `call_mcp` receipt of a call refused for `requesterRefusal`,
   * which the turn's answer is told from: one per tool, turn and reason,
   * however often it is called.
   */
  recordRequesterRefusal(input: GitHubRequesterRefusalRecord): Promise<void>;
}

export type GitHubRequesterRefusalRecord = Omit<
  GitHubToolCallRecord,
  "requestId" | "actor"
> & {
  /** The session's agent, which the record names whoever its actor is. */
  agentId: string;
  /** The turn the refusal was judged on. */
  turnId: string | null;
  /** `refusedCallActor`. */
  actor: ReceiptActor | null;
  reason: AttemptRequesterRefusal | SharedToolsRefusal;
  message: string;
};

export type GitHubToolCallRecord = {
  ownerId: string;
  sessionId: string;
  attemptId: string;
  tool: string;
  requestId: string;
  actor: ReceiptActor;
};

export type GitHubToolCallOutcome =
  | { outcome: "recorded"; receiptId: string }
  | { outcome: "stale_epoch" | "lease_expired" };
