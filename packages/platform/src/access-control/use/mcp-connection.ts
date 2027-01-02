import { createHash } from "node:crypto";
import {
  type AgentAccountOff,
  type AgentId,
  mcpPartUrl,
  type UserId,
} from "@werft-ai/contracts";
import {
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpCredential,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "../../extensions/ports/workspace-mcp-store.ts";
import {
  type AttemptRequesterRefusal,
  attemptRequesterRefusal,
} from "../attempt-requesters.ts";
import type {
  ChannelAgentAccountGate,
  McpChannelGuests,
  McpConnectionFacts,
  McpConnectionFactsReader,
  McpConnectionOwner,
  McpPlaceChannel,
} from "../ports/mcp-connection-facts.ts";
import type { SessionToolsGate, SharedToolsRefusal } from "../session-tools.ts";
import {
  chosenMcpConnection,
  type McpSituation,
} from "./mcp-connection-rules.ts";

/** The connection a call uses, and whose it is: one answer, never two. */
export type UsedMcpConnection = {
  subject: WorkspaceMcpSubject;
  owner: McpConnectionOwner;
  state: "active" | "needs_reauth";
  generation: number;
  authKind: "none" | "oauth" | "bearer";
};

export type McpConnectionChoiceDeps = {
  /** Absent, no channel's guests are known and none uses the agent's own. */
  agentAccount?: ChannelAgentAccountGate;
  onPauseError?: (error: unknown) => void;
};

/**
 * Whose connection an exchange with the server uses now, or null when there
 * is none for it. One that has to be signed in again is still the one: the
 * call is refused on it, never moved to another's. A person's own is the
 * exception: until they sign in again it is as if they had none.
 */
export function createMcpConnectionChoice(deps: McpConnectionChoiceDeps) {
  async function guestsOf(
    { workspaceId, agentId }: McpConnectionFacts,
    { installationId, channelId }: McpPlaceChannel,
  ): Promise<McpChannelGuests> {
    if (deps.agentAccount === undefined || channelId === null) return "unknown";
    const guests = await deps.agentAccount.guestsIn(
      workspaceId,
      agentId,
      channelId,
    );
    if (guests === "present" && installationId !== null) {
      // The event that told of the guest may have been lost. The call goes on
      // the workspace's connection whether or not the pause is written.
      await deps.agentAccount
        .pause({ installationId, channelId })
        .catch((error: unknown) => deps.onPauseError?.(error));
    }
    return guests;
  }

  return async function chosen(
    facts: McpConnectionFacts,
    shared = false,
  ): Promise<UsedMcpConnection | null> {
    const { connection, agentConnection, personConnection, place } = facts;
    const choose = (guests: McpSituation["guests"]) =>
      chosenMcpConnection(
        {
          place,
          askedBy: facts.askedBy,
          askedFromOutside: facts.askedFromOutside,
          guests,
          shared,
        },
        {
          user: personConnection !== null,
          agent: agentConnection !== null,
          workspace: connection !== null && connection.state !== "none",
        },
      );
    let owner = choose("absent");
    // Slack is asked of guests only where the answer hangs on them.
    if (owner === "agent" && place?.kind === "channels") {
      owner = choose(
        widestGuests(
          await Promise.all(place.channels.map((one) => guestsOf(facts, one))),
        ),
      );
    }
    if (owner === "user" && personConnection !== null) {
      const { userId, generation, authKind } = personConnection;
      const subject = { kind: "user", userId } as const;
      return { subject, owner, state: "active", generation, authKind };
    }
    if (owner === "agent" && agentConnection !== null) {
      const { state, generation, authKind } = agentConnection;
      const agentId = facts.agentId as AgentId;
      const subject = { kind: "agent", agentId } as const;
      return { subject, owner, state, generation, authKind };
    }
    if (owner !== "workspace" || connection === null) return null;
    const { state, generation } = connection;
    if (state === "none") return null;
    const { authKind } = facts;
    const subject = WORKSPACE_MCP_WORKSPACE;
    return { subject, owner, state, generation, authKind };
  };
}

const widestGuests = (found: readonly McpChannelGuests[]): McpChannelGuests =>
  found.find((guests) => guests === "present") ??
  found.find((guests) => guests !== "absent") ??
  "absent";

/** The used connection's mark on the server's sessions, no one's name in it. */
export const usedConnectionMark = (
  serverId: string,
  { subject, generation }: Pick<UsedMcpConnection, "subject" | "generation">,
) =>
  createHash("sha256")
    .update(
      JSON.stringify([serverId, workspaceMcpSubjectRef(subject), generation]),
    )
    .digest("hex")
    .slice(0, 16);

/** The used connection as a `call_mcp` receipt names it. */
export const usedConnectionResult = (
  used: UsedMcpConnection,
): {
  connection_generation: number;
  connection_owner: McpConnectionOwner;
  connection_user_id?: UserId;
  connection_auth_kind: UsedMcpConnection["authKind"];
} => ({
  connection_generation: used.generation,
  connection_owner: used.owner,
  ...(used.subject.kind === "user"
    ? { connection_user_id: used.subject.userId }
    : {}),
  connection_auth_kind: used.authKind,
});

/**
 * What a call's receipt keeps for the line under its turn's answer: any call
 * while the person's own account is to be signed in to again, and with none
 * connected only a write under the agent's.
 */
function ownAccountUnusedResult(
  unused: McpConnectionFacts["ownAccountUnused"],
  used: UsedMcpConnection,
  tool: string,
) {
  const told =
    unused?.reason === "sign_in_again" ||
    (unused?.reason === "not_connected" &&
      used.owner === "agent" &&
      unused.writes.includes(tool));
  return told ? { own_account_unused: unused.reason } : {};
}

/** A connection a call may go out on, and the only way to what opens it. */
export type McpConnectionUse = {
  used: UsedMcpConnection;
  /** The address the call goes to. */
  url: string;
  /** What tells a session of the server's begun on this connection. */
  mark: string;
  /**
   * The headers that sign the call in, refreshed first when near expiry: none
   * for a server that takes no credential, null when there is nothing to use.
   */
  open(): Promise<[string, string][] | null>;
  /** What the call's receipt says of the connection. */
  receiptOf(
    tool: string,
  ): ReturnType<typeof usedConnectionResult> &
    ReturnType<typeof ownAccountUnusedResult>;
};

export type McpConnectionAnswer =
  | ({ outcome: "use" } & McpConnectionUse)
  /** It is the one to use, and has to be signed in to again. */
  | { outcome: "sign_in_again"; used: UsedMcpConnection }
  /** No connection serves the call; `todo` would have the agent's used. */
  | { outcome: "none"; todo: AgentAccountOff["todo"] | null }
  | {
      outcome: "refused";
      why:
        | AttemptRequesterRefusal
        | SharedToolsRefusal
        | "workspace_server_unavailable";
      /** The reason is who asked, not the place the session is in. */
      forRequester: boolean;
    };

/**
 * The one way from a call to a connection: reads what the call is judged on,
 * says whose connection it uses, and opens that one alone. Nothing is kept
 * between calls.
 */
export function createMcpConnections<Facts extends McpConnectionFacts>(
  deps: McpConnectionChoiceDeps & {
    facts: McpConnectionFactsReader<Facts>;
    tools: SessionToolsGate;
    /** Refreshed first when near expiry; null when there is none to use. */
    credentialFor: (
      workspaceId: string,
      serverId: string,
      subject: WorkspaceMcpSubject,
    ) => Promise<WorkspaceMcpCredential | null>;
  },
) {
  const chosen = createMcpConnectionChoice(deps);

  async function answered(
    facts: Facts,
    tools: Awaited<ReturnType<SessionToolsGate>>,
    call: { part?: string | undefined; connecting: boolean },
  ): Promise<McpConnectionAnswer> {
    // Before anything of the server is read: no exchange at all where a guest
    // takes part or the channel keeps connected tools off, or where that is
    // not known. Before the first turn the engine only connects and lists what
    // it may call.
    const forRequester = attemptRequesterRefusal(facts, call);
    if (forRequester !== null) {
      return { outcome: "refused", why: forRequester, forRequester: true };
    }
    if (tools.refused !== null) {
      return { outcome: "refused", why: tools.refused, forRequester: false };
    }
    // The registered address, or the other server of it the route names.
    const url =
      facts.available && facts.url !== null && facts.connection !== null
        ? mcpPartUrl(facts.url, call.part)
        : null;
    if (url === null) {
      const why = "workspace_server_unavailable";
      return { outcome: "refused", why, forRequester: false };
    }
    // One connection per exchange, chosen before anything goes out: whatever
    // the server answers, the call is not sent again on another's.
    const used = await chosen(facts, tools.shared);
    if (used === null) {
      const todo =
        !tools.shared && facts.agentConnection !== null
          ? (facts.place?.todo ?? null)
          : null;
      return { outcome: "none", todo };
    }
    if (used.state === "needs_reauth")
      return { outcome: "sign_in_again", used };
    const unused = tools.shared ? null : facts.ownAccountUnused;
    return {
      outcome: "use",
      used,
      url,
      mark: usedConnectionMark(facts.serverId, used),
      async open() {
        const { workspaceId, serverId } = facts;
        const credential = await deps.credentialFor(
          workspaceId,
          serverId,
          used.subject,
        );
        if (credential === null) return null;
        if (credential.kind === "none") return [];
        const token =
          credential.kind === "bearer"
            ? credential.token
            : credential.accessToken;
        return [["authorization", `Bearer ${token}`]];
      },
      receiptOf: (tool) => ({
        ...usedConnectionResult(used),
        ...ownAccountUnusedResult(unused, used, tool),
      }),
    };
  }

  return {
    /** Null when the route is not one of the session's workspace servers. */
    async connection(
      at: { sessionId: string; attemptId: string; server: string },
      call: { part?: string | undefined; connecting: boolean },
    ): Promise<{ facts: Facts; answer: McpConnectionAnswer } | null> {
      // First: it may wait for Slack, and who takes part is read as of after.
      const tools = await deps.tools({ sessionId: at.sessionId });
      const facts = await deps.facts.sessionState(at);
      return facts === null
        ? null
        : { facts, answer: await answered(facts, tools, call) };
    },
    /** As a call made now would choose, for what only names the connection. */
    chosen,
  };
}

export type McpConnections<Facts extends McpConnectionFacts> = ReturnType<
  typeof createMcpConnections<Facts>
>;
