import type { AgentError, AgentWho } from "@werft-ai/contracts/agent-error";
import type { AgentBudgetRead } from "../../agents/ports/agent-budget-store.ts";

/** Whose status is asked for, and who reads the answer. */
export type StatusAsk = {
  workspaceId: string;
  agentId: string;
  /** The session the call comes from, or the task of the thread it is asked in. */
  sessionId: string | null;
  /** The conversation's thread it is asked in; null for a call of a session. */
  topicId: string | null;
  /**
   * Who asked, where nobody else reads the answer. Null anywhere else, for
   * a run no person asked for and for work another agent handed on.
   */
  alone: string | null;
  /**
   * For the workspace's assistant, the person it works for, who alone reads
   * the answer: its servers are signed in to as them.
   */
  assistantOf?: string;
  /** Someone from outside the company may read it, or nobody can tell. */
  outsiders: boolean;
  /**
   * Everyone who reads the answer may open the session, so more than how it is
   * may be told of it. True with no session.
   */
  opens: boolean;
};

/**
 * Whether one kind of GitHub work is on, and where it is off: `never_here` is
 * the session's own, whatever the settings say, and `not_asked` the turn's.
 */
export type StatusSwitch =
  | "on"
  | "off_for_agent"
  | "off_for_workspace"
  | "never_here"
  | "not_asked";

/**
 * What the agent is connected to. No column that holds a secret is read: a
 * credential is told only by whether it is set.
 */
export type StatusConnections = {
  github: {
    /** The workspace has a GitHub App with an installation not suspended. */
    app: boolean;
    /** The agent's GitHub switch, now and as the session started. */
    agentEnabled: boolean;
    /** The repositories its GitHub settings name. */
    repositories: readonly { owner: string; name: string }[];
    approveReviews: StatusSwitch;
    runWorkflows: StatusSwitch;
    mergePullRequests: StatusSwitch;
  };
  slack: {
    /** The agent has a Slack app: one Werft created, or a linked identity. */
    app: boolean;
    /** The agent's bot identity is active, so the app is installed. */
    identity: boolean;
    /** The channels the agent listens in. */
    channels: readonly {
      /** Null for a channel no conversation has started in yet. */
      conversationId: string | null;
      channelId: string;
      /** The name last seen; null when none was kept. */
      name: string | null;
      private: boolean;
      listen: "free" | "mention";
    }[];
  };
  /**
   * `left_out`: on for the agent, and not in this session. `not_prepared`:
   * nobody can sign in to it until a workspace owner finishes setting it up.
   */
  mcpServers: readonly {
    name: string;
    state: "connected" | "sign_in_needed" | "not_prepared" | "left_out";
    /**
     * Its new or changed tools that stay off until a workspace owner turns
     * them on, by name alone: nothing else of a tool is the server's to say
     * here. `agentMcpToolsShown` says who is told of which.
     */
    toolsOff: readonly {
      name: string;
      agentAccountOnly: boolean;
      /** Off in the list of the assistant's person, who turns it on alone. */
      personTurnsOn?: boolean;
    }[];
  }[];
  skills: readonly { name: string; scope: string }[];
  /** The engine tools the release allows. */
  tools: readonly string[];
};

/**
 * The one person who asked and alone reads the answer, and so may be told by
 * name an address the agent was refused: every one when they manage the agent
 * or own the workspace, and otherwise those refused in a turn they asked for.
 */
export type AddressReader = { userId: string; manages: boolean };

/** What became of the agent's request to allow an address it was refused. */
export type AddressRequest = {
  /** With its port; null where who reads it is told only how it stands. */
  address: string | null;
  state: "waiting" | "turned_down" | "allowed" | "cancelled";
  /** Null while it waits for a workspace owner. */
  decidedAt: Date | null;
};

/** Something Werft stopped in the session, judged again now. */
export type StatusStopped = {
  error: AgentError;
  at: Date;
  /** Whether the same call would be stopped now. */
  still: boolean | "unknown";
  /**
   * The address its message names, by each port that can be meant, and as the
   * message has it; absent for none.
   */
  names?: { addresses: readonly string[]; text: string };
  /** Of the address it was stopped at; absent when none was made. */
  request?: AddressRequest;
};

export type StatusAddress = {
  host: string;
  port: number;
  kind: "allow" | "block";
  /** Null: every method. */
  methods: readonly string[] | null;
  /** None: every path. */
  pathPatterns: readonly string[];
  forWorkspace: boolean;
};

export type StatusSecret = {
  name: string;
  /** Where it is set in the session. */
  variables: readonly string[];
  /** Its key goes nowhere else. */
  addresses: readonly string[];
  set: boolean;
};

export type StatusApproval = {
  /** The tool whose call waits, or the question asked. */
  what: string;
  kind: "permission" | "question";
  since: Date;
  /** Who may answer it. */
  who: readonly AgentWho[];
};

/** Who wrote words that are told: a session, or a turn of a conversation. */
export type WordsWriter = { sessionId: string } | { turnId: string };

export type StatusWait = {
  for: string;
  /** What it waits on, such as `acme/api#12` or an MCP server's name. */
  on: string | null;
  note: { text: string; by: WordsWriter } | null;
  state: string;
  since: Date;
  until: Date;
};

export type StatusSession = {
  status: string;
  admission: string;
  pauseReason: string | null;
  startedAt: Date;
  lastActiveAt: Date;
};

/** What the status tool reads; none of it says who may be told. */
export interface WerftStatusStore {
  /** Null once there is no such agent, or the session pins no release. */
  connections(ask: StatusAsk): Promise<StatusConnections | null>;
  /** The latest things stopped in the session, the newest first. */
  stopped(ask: StatusAsk): Promise<StatusStopped[]>;
  /** One of them by the `id` its error had; null for none in this session. */
  stoppedOf(ask: StatusAsk, id: string): Promise<StatusStopped | null>;
  /**
   * The addresses refused in the session that may be named in the answer, to
   * `reader` or because a notice in its thread names them to all who read it,
   * each with the stored sources of the turn that asked for it.
   */
  addressesTold(
    ask: StatusAsk,
    reader: AddressReader | null,
  ): Promise<ReadonlyMap<string, unknown>>;
  packages(
    ask: StatusAsk,
  ): Promise<{ enabled: boolean; minReleaseAgeDays: number }>;
  /** Every address placed for the agent, and whether it reads public ones. */
  addresses(
    ask: StatusAsk,
  ): Promise<{ entries: StatusAddress[]; publicWebRead: boolean }>;
  secrets(ask: StatusAsk): Promise<StatusSecret[]>;
  budget(ask: StatusAsk): Promise<AgentBudgetRead | null>;
  approvals(ask: StatusAsk): Promise<StatusApproval[]>;
  waits(ask: StatusAsk): Promise<StatusWait[]>;
  session(ask: StatusAsk): Promise<StatusSession | null>;
}
