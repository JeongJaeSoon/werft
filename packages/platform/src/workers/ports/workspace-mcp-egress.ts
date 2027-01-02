import type {
  AgentAccountOff,
  ReceiptActor,
  UserId,
} from "@werft-ai/contracts";
import type {
  AttemptRequesterRefusal,
  SharedToolsRefusal,
} from "../../access-control/index.ts";
import type {
  McpConnectionFacts,
  McpConnectionOwner,
} from "../../access-control/ports/mcp-connection-facts.ts";
import type { WorkspaceMcpToolBlocker } from "../../catalog/index.ts";
import type { DocumentAsk, McpSeenTools } from "../../extensions/index.ts";
import type {
  GivenCallAllow,
  GivenMcpConfirm,
} from "../mcp-egress/mcp-confirm.ts";
import type {
  McpCallRefusalRecord,
  McpRefusalCap,
  McpRoutine,
  RefusalReceiptId,
  RoutineRefusalRecord,
} from "./mcp-egress.ts";

/**
 * Why a workspace MCP server's exchange was refused. Every one is a
 * CREDENTIAL_UNBOUND `call_mcp` receipt; the reason tells them apart.
 */
export type WorkspaceMcpRefusalReason =
  // The server is gone from the workspace, renamed or moved to another URL
  // since the session started, or the agent turned it off.
  | "workspace_server_unavailable"
  // An owner has to connect the server again.
  | "oauth_needs_reauth"
  // The server holds no credential to send, or it could not be refreshed.
  | "credential_unavailable"
  // A server registered as public now resolves to one of the installation's
  // own addresses, or to one it may not reach.
  | "address_not_allowed"
  // The egress proxy is from before the `allow` mark, so it would hold the
  // server's host to its allowlists, and the host is on neither.
  | "egress_proxy_outdated"
  // Who asked for the attempt's turns.
  | AttemptRequesterRefusal
  // A channel the session answers in.
  | SharedToolsRefusal;

/** The tools one connection to the server may call for the session. */
export type WorkspaceMcpCallableTools = {
  /**
   * The `mcp__<name>__<tool>` names it may call now: the snapshot's, still
   * listed to the connection, less every deny source as the rows are now.
   */
  tools: readonly string[];
  /**
   * Of the tools the session started with, the ones the workspace's tool
   * rules block now, by full name, with who blocks each.
   */
  toolBlocks: Readonly<Record<string, WorkspaceMcpToolBlocker>>;
  /** Of the same, the ones the server does not list to this connection now. */
  unlisted?: readonly string[] | undefined;
  /** Of `tools`, the ones a person allows each call of on its own. */
  asks?: readonly string[] | undefined;
};

/**
 * What a workspace server's route is judged on, read fresh per exchange: whose
 * connection it uses, and what each may call. Its own tools are the
 * workspace's connection's.
 */
export type WorkspaceMcpSessionState = WorkspaceMcpCallableTools & {
  agentConnection: WorkspaceMcpCallableTools | null;
  personConnection: WorkspaceMcpCallableTools | null;
} & McpConnectionFacts & {
    ownerId: string;
    releaseId: string;
    /** The session is a person's with the assistant. */
    ofAssistant?: boolean;
    /**
     * What the URL was registered as; null when the row is gone or from
     * before, which the egress proxy's own lists go on deciding.
     */
    network: "public" | "private" | null;
    /** The turn the attempt is running, by its public id; null between turns. */
    turnId: string | null;
    /** Who the running turn's calls act as, for receipts only. */
    actor: ReceiptActor | null;
    /** The routine whose work the running turn is, for receipts only. */
    routine: McpRoutine | null;
    /**
     * Where the running turn's answer goes, for receipts only: the kind of each
     * Slack channel, `unknown` for one not kept, or `web` or `api` for none.
     */
    answersIn: readonly string[];
    /**
     * Who had the running turn run again after it ended unknown, null when that
     * was not kept; absent when nobody had.
     */
    recoveredBy?: ReceiptActor | null | undefined;
  };

export type WorkspaceMcpRefusalRecord = RoutineRefusalRecord<{
  attempt_id: string;
  agent_id: string;
  release_id: string;
  server_id: string;
  workspace_server_id: string;
  /** The connection's generation when refused; null when the row is gone. */
  connection_generation: number | null;
  /** Absent when refused before the call's connection was chosen. */
  connection_owner?: McpConnectionOwner;
  connection_auth_kind?: "none" | "oauth" | "bearer";
  /** Absent for any method but tools/call. */
  tool?: string;
  reason: WorkspaceMcpRefusalReason;
  /** Only the agent's own account would do, and this would have it used. */
  agent_account_todo?: AgentAccountOff["todo"];
  /** The reason is who asked, not the place the session is in. */
  for_requester?: true;
}>;

/**
 * A workspace server's own 401 or 403 to an exchange it was sent, as the
 * egress proxy reported it. Not Werft's refusal: the call went out.
 */
export type WorkspaceMcpServerRefusalRecord = RoutineRefusalRecord<{
  attempt_id: string;
  agent_id: string;
  release_id: string;
  server_id: string;
  workspace_server_id: string;
  /** The connection's generation when reported; null when the row is gone. */
  connection_generation: number | null;
  /** As a call made when reported would choose; absent when none is there. */
  connection_owner?: McpConnectionOwner;
  connection_auth_kind?: "none" | "oauth" | "bearer";
  /** Null for a GET or DELETE. */
  method: string | null;
  /** Null for any method but tools/call. */
  tool: string | null;
  upstream_status: 401 | 403;
  reason: "mcp_server_unauthorized" | "mcp_server_forbidden";
}>;

/** A call that goes only on its person's allow for this very call. */
export type AllowedWrite = {
  /** The tool as a request about it names it. */
  tool: string;
  /** `approvalInputHash` of the tool and what goes out; null when untold. */
  inputHash: string | null;
  /** The egress proxy's exchange that asks; absent for a call made here. */
  exchangeId?: string | undefined;
};

/**
 * A tool call forwarded to a workspace server, under the connection whose
 * credential it carries. Whether the server ran it is not seen.
 */
export type WorkspaceMcpCallRecord = {
  id: string;
  ownerId: string;
  sessionId: string;
  turnId: string | null;
  actor: ReceiptActor | null;
  /**
   * Set on a call a person is asked about: it goes out on one of these
   * allows alone (`standingCallAllows`).
   */
  write?: AllowedWrite & { requestIds: readonly string[] };
  result: {
    attempt_id: string;
    agent_id: string;
    release_id: string;
    server_id: string;
    workspace_server_id: string;
    connection_generation: number;
    connection_owner: McpConnectionOwner;
    /** Whose, of a person's own. */
    connection_user_id?: UserId;
    connection_auth_kind: "none" | "oauth" | "bearer";
    /** The turn's answer says the person's own account was not used, and why. */
    own_account_unused?: "sign_in_again" | "not_connected";
    tool: string;
    /** `answersIn` when the call went out. */
    place: readonly string[];
    recovered_by?: ReceiptActor | null;
    /** On another receipt too when the proxy asked about the call again. */
    exchange_id?: string;
  } & Partial<McpRoutine>;
};

/** The reads behind a workspace server's grant, and its receipts. */
/** The workspace servers a session started with, by name and address. */
export interface SessionMcpServersReader {
  sessionServers(sessionId: string): Promise<{ name: string; url: string }[]>;
}

/**
 * What the agent said its person asked of where new documents go: of the work
 * the attempt's running turn does, in this turn or in one it goes on from.
 */
export interface DocumentAskStore {
  noteDocumentAsk(
    at: { sessionId: string; attemptId: string },
    asked: DocumentAsk,
  ): Promise<void>;
  /** Each once, as stored: a later release may have written others. */
  documentAsks(at: { sessionId: string; attemptId: string }): Promise<string[]>;
}

export interface WorkspaceMcpEgressStore {
  /**
   * Null when the session's snapshot names no workspace server called
   * `server`: the route is not a workspace server's.
   */
  sessionState(input: {
    sessionId: string;
    attemptId: string;
    server: string;
  }): Promise<WorkspaceMcpSessionState | null>;
  /** As `McpEgressStore.recordRefusal`; a server's own refusal takes no cap. */
  recordRefusal(
    record:
      | WorkspaceMcpRefusalRecord
      | McpCallRefusalRecord
      | WorkspaceMcpServerRefusalRecord,
    cap?: McpRefusalCap,
  ): Promise<RefusalReceiptId>;
  /**
   * Keeps the tools the server just listed to a session by the connection
   * (`subject`, at `generation`), for its page to say what changed since they
   * were read there. `part` is the server's, `""` its own address. It turns
   * no tool on or off.
   */
  noteTools(input: {
    connection: { serverId: string; subject: string; generation: number };
    part: string;
    tools: McpSeenTools["parts"][string];
  }): Promise<void>;
  /**
   * An `accepted` receipt for a tool call sent upstream, written only while
   * the call's attempt still holds its fence and lease, judged under the
   * session and attempt row locks a fence takes, and while the connection is
   * still active at the generation named. Nothing is written otherwise:
   * `fenced` when the attempt was fenced out, `reconnected` when the
   * connection moved, and `not_allowed` when the call's `write` has no allow
   * of its person's left, which a recorded one uses up.
   */
  recordCall(record: WorkspaceMcpCallRecord): Promise<WorkspaceMcpCallOutcome>;
}

/** What people answered when a workspace server asked them about a call. */
export interface McpConfirmStore {
  /**
   * The allows for the call, asked by the attempt's running turn and used by
   * no call yet, newest first; one this exchange used is given to it again.
   */
  given(input: {
    sessionId: string;
    attemptId: string;
    callSha256: string;
    exchangeId: string | undefined;
  }): Promise<GivenMcpConfirm[]>;
  /**
   * The allows for a call of a tool set to always ask, of these arguments and
   * used by no other call, newest first. `recordCall` judges the rest.
   */
  givenForCall(input: {
    sessionId: string;
    tool: string;
    inputHash: string;
    exchangeId: string | undefined;
  }): Promise<GivenCallAllow[]>;
  /** Uses the allow up; false when another call did before. */
  spend(input: {
    sessionId: string;
    requestId: string;
    exchangeId: string | undefined;
  }): Promise<boolean>;
}

export type WorkspaceMcpCallOutcome =
  | "recorded"
  | "fenced"
  | "reconnected"
  | "not_allowed";
