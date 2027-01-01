import type {
  AgentAccountOff,
  ReceiptActor,
  SlackUserKind,
  UserId,
} from "@werft-ai/contracts";
import type { SharedToolsRefusal } from "../../access-control/index.ts";
import type { WorkspaceMcpToolBlocker } from "../../catalog/index.ts";
import type { McpSeenTools } from "../../extensions/index.ts";
import type {
  AttemptRequesterRefusal,
  AttemptRequesters,
} from "../attempt-requesters.ts";
import type { GivenMcpConfirm } from "../mcp-egress/mcp-confirm.ts";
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

/** Whose connection a call went out on: the workspace's, or the agent's or the person's own. */
export type WorkspaceMcpConnectionOwner = "workspace" | "agent" | "user";

/**
 * A channel a session's answers land in, and the switch its agent's managers
 * have there: `paused` is on, and stopped since a guest was seen in it.
 */
export type WorkspaceMcpAudienceChannel = {
  installationId: string | null;
  channelId: string | null;
  agentAccount: "on" | "off" | "paused";
};

/** What would have the agent's own account used, where that is known. */
type AgentAccountTodo = { todo?: AgentAccountOff["todo"] };

/**
 * Who sees what a session's calls bring back, as far as it decides whose
 * connection they use: the channels it answers in now, else, for a direct
 * message or a web session, who may open it and whose words its turns
 * act on (`McpAccountPlace`).
 */
export type WorkspaceMcpAudience =
  | ({ kind: "personal"; insideAgent: boolean } & AgentAccountTodo)
  | { kind: "team_web" }
  | ({ kind: "wide_web" } & AgentAccountTodo)
  | {
      kind: "channels";
      /** The running turn is a routine's. */
      routine: boolean;
      channels: readonly WorkspaceMcpAudienceChannel[];
    };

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
  /** Of `tools`, the ones the server marked read-only. */
  reads?: readonly string[] | undefined;
};

/**
 * What a workspace server's route is judged on, read fresh per exchange. Its
 * own tools are the workspace's connection's.
 */
export type WorkspaceMcpSessionState = WorkspaceMcpCallableTools & {
  ownerId: string;
  workspaceId: string;
  agentId: string;
  releaseId: string;
  /** The session is a person's with the assistant. */
  ofAssistant?: boolean;
  /** The snapshot's server by the route's name. */
  serverId: string;
  /**
   * The row with the snapshot's id is in the session's workspace under the
   * snapshot's name and URL, and the agent has it on.
   */
  available: boolean;
  /** The row's URL; null when the row is gone. */
  url: string | null;
  /**
   * What the URL was registered as; null when the row is gone or from
   * before, which the egress proxy's own lists go on deciding.
   */
  network: "public" | "private" | null;
  /** The workspace's own connection; null when the row is gone. */
  connection: {
    state: "none" | "active" | "needs_reauth";
    generation: number;
  } | null;
  /** How the workspace's own connection signs in. */
  authKind: "none" | "oauth" | "bearer";
  /** The agent's own connection; null when it has none. */
  agentConnection:
    | ({
        state: "active" | "needs_reauth";
        generation: number;
        authKind: "oauth" | "bearer";
      } & WorkspaceMcpCallableTools)
    | null;
  /**
   * The own connection of the person who holds the session, once the running
   * attempt's calls may use it; null otherwise, whatever they connected.
   */
  personConnection:
    | ({
        userId: UserId;
        generation: number;
        authKind: "oauth" | "bearer";
      } & WorkspaceMcpCallableTools)
    | null;
  /**
   * Why that person's own account is not there, where it would have come
   * first: they are to sign in to it again, or connected none, with the tools
   * (bare names) that write as the agent's own account is listed them.
   */
  ownAccountUnused?:
    | { reason: "sign_in_again" }
    | { reason: "not_connected"; writes: readonly string[] }
    | null;
  /** Null when neither has a connection of their own: nothing to choose. */
  audience: WorkspaceMcpAudience | null;
  /** The turn the attempt is running, by its public id; null between turns. */
  turnId: string | null;
  /**
   * Who the running turn's Slack requester is to the workspace; `unknown`
   * for a turn that did not keep it, null when no turn runs or its requester
   * is no Slack person.
   */
  requesterSlackKind: SlackUserKind | "unknown" | null;
  /** Who asked for the turns the attempt has run, all together. */
  attemptRequesters: AttemptRequesters;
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
  connection_owner?: WorkspaceMcpConnectionOwner;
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
  connection_owner?: WorkspaceMcpConnectionOwner;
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
  /** Set on the assistant's call of a tool not marked read-only. */
  write?: AllowedWrite;
  result: {
    attempt_id: string;
    agent_id: string;
    release_id: string;
    server_id: string;
    workspace_server_id: string;
    connection_generation: number;
    connection_owner: WorkspaceMcpConnectionOwner;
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
   * no call yet, newest first.
   */
  given(input: {
    sessionId: string;
    attemptId: string;
    callSha256: string;
  }): Promise<GivenMcpConfirm[]>;
  /** Uses the allow up; false when another call did before. */
  spend(input: { sessionId: string; requestId: string }): Promise<boolean>;
}

export type WorkspaceMcpCallOutcome =
  | "recorded"
  | "fenced"
  | "reconnected"
  | "not_allowed";
