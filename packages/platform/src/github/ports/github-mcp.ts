import type {
  AgentGitHub,
  GitHubCeiling,
  GitHubPolicySource,
  ReceiptActor,
} from "@werft-ai/contracts";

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
  github: AgentGitHub | null;
  /** `agents.github_enabled` now. */
  enabled: boolean;
  /**
   * The workspace's feature ceiling now, so a refusal can say where a switch
   * is off. Absent: not read.
   */
  ceiling?: GitHubCeiling;
  /**
   * The credential that created the session, with the release's agent: who
   * an MCP call acts as. A session a routine of the same agent opened names
   * no person; it acts as the routine's installation, for that agent, except
   * in a turn a person sent there, which acts as that person. Null when the
   * session records neither.
   */
  actor: ReceiptActor | null;
};

/** The routine whose run the attempt's running turn is, and that run. */
export type GitHubMcpRoutineTurn = {
  routineId: string;
  /** Null when no run of the routine names the turn. */
  runId: string | null;
};

export type GitHubRoutineWriteRefusal = {
  ownerId: string;
  sessionId: string;
  attemptId: string;
  tool: string;
  requestId: string;
  actor: ReceiptActor;
  routine: GitHubMcpRoutineTurn;
};

export interface GitHubMcpStore {
  /** Null when the session pins no agent release. */
  sessionState(sessionId: string): Promise<GitHubMcpSessionState | null>;
  /** The attempt's running turn, read when a push request starts. */
  runningTurn(input: {
    sessionId: string;
    attemptId: string;
  }): Promise<number | null>;
  /**
   * The record a tool that writes to GitHub at once leaves before GitHub is
   * called: a `call_mcp` receipt naming the attempt's running turn. Written
   * only while the attempt still holds its fence and lease, judged under the
   * session and attempt row locks a fence takes, so nothing is recorded, or
   * sent, after the attempt is fenced out.
   */
  recordToolCall(input: GitHubToolCallRecord): Promise<GitHubToolCallOutcome>;
  /**
   * The routine the attempt's running turn was asked by, whoever started the
   * session; null for any other turn, and between turns.
   */
  routineTurn(input: {
    sessionId: string;
    attemptId: string;
  }): Promise<GitHubMcpRoutineTurn | null>;
  /**
   * A write a routine's turn may not make: a refused `call_mcp` receipt
   * naming the routine and its run, and the run's first such time.
   */
  recordRoutineWriteRefusal(input: GitHubRoutineWriteRefusal): Promise<void>;
}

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
