import { createHash } from "node:crypto";
import type { AgentId } from "@werft-ai/contracts";
import {
  chooseMcpAccount,
  type McpAccountPlace,
  type McpChannelGuests,
  WORKSPACE_MCP_WORKSPACE,
  type WorkspaceMcpSubject,
  workspaceMcpSubjectRef,
} from "../../extensions/index.ts";
import type {
  WorkspaceMcpAudience,
  WorkspaceMcpAudienceChannel,
  WorkspaceMcpCallableTools,
  WorkspaceMcpConnectionOwner,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";

/** Asked about a channel whose agent account is on, before a call uses it. */
export interface ChannelAgentAccountGate {
  /** `unknown` is taken as `present`; may wait a few seconds. */
  guestsIn(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<McpChannelGuests>;
  /** Pauses the channel's agent account, once, and tells its managers. */
  pause(channel: {
    installationId: string;
    channelId: string;
  }): Promise<unknown>;
}

export type WorkspaceMcpConnectionDeps = {
  /** Absent, no channel's guests are known and none uses the agent's own. */
  agentAccount?: ChannelAgentAccountGate;
  onPauseError?: (error: unknown) => void;
};

/** The connection a call uses. */
export type WorkspaceMcpUsedConnection = {
  subject: WorkspaceMcpSubject;
  owner: WorkspaceMcpConnectionOwner;
  state: "active" | "needs_reauth";
  generation: number;
  authKind: "none" | "oauth" | "bearer";
} & WorkspaceMcpCallableTools;

async function guestsOf(
  state: Pick<WorkspaceMcpSessionState, "workspaceId" | "agentId">,
  channel: WorkspaceMcpAudienceChannel,
  deps: WorkspaceMcpConnectionDeps,
): Promise<McpChannelGuests> {
  const { installationId, channelId } = channel;
  if (deps.agentAccount === undefined || channelId === null) return "unknown";
  const guests = await deps.agentAccount.guestsIn(
    state.workspaceId,
    state.agentId,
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

/**
 * The place a session's audience makes, for the one choice of the account.
 * `guestsOf` is asked of its channels only once each is known to be on.
 */
export async function mcpAccountPlaceOf(
  audience: WorkspaceMcpAudience | null,
  guestsOf: (channel: WorkspaceMcpAudienceChannel) => Promise<McpChannelGuests>,
): Promise<McpAccountPlace> {
  if (audience === null) return { kind: "wide_web" };
  if (audience.kind !== "channels") return audience;
  const kind = audience.routine ? "routine" : "channel";
  // Answers land in every one of them, so each has to have it on.
  if (
    audience.channels.length === 0 ||
    audience.channels.some((channel) => channel.agentAccount !== "on")
  ) {
    return { kind, switchedOn: false, guests: "unknown" };
  }
  const guests = await Promise.all(audience.channels.map(guestsOf));
  return {
    kind,
    switchedOn: true,
    guests:
      guests.find((found) => found === "present") ??
      guests.find((found) => found !== "absent") ??
      "absent",
  };
}

/**
 * Whose connection an exchange with the server uses now, or null when there
 * is none for it. One that has to be signed in again is still the one: the
 * call is refused on it, never moved to another's. A person's own is the
 * exception: until they sign in again it is as if they had none.
 */
export async function usedMcpConnection(
  state: Pick<
    WorkspaceMcpSessionState,
    | "workspaceId"
    | "agentId"
    | "connection"
    | "authKind"
    | "agentConnection"
    | "personConnection"
    | "audience"
    | keyof WorkspaceMcpCallableTools
  >,
  deps: WorkspaceMcpConnectionDeps,
): Promise<WorkspaceMcpUsedConnection | null> {
  const { connection, agentConnection, personConnection } = state;
  const agentId = state.agentId as AgentId;
  const choice = chooseMcpAccount({
    place: await mcpAccountPlaceOf(
      agentConnection === null && personConnection === null
        ? null
        : state.audience,
      (channel) => guestsOf(state, channel, deps),
    ),
    personalChosen: false,
    connections: {
      user: personConnection?.userId ?? null,
      agent: agentConnection === null ? null : agentId,
      workspace: connection !== null && connection.state !== "none",
    },
  });
  if (choice.outcome === "refused") return null;
  if (choice.account.kind === "user" && personConnection !== null) {
    const { userId, ...own } = personConnection;
    return {
      subject: { kind: "user", userId },
      owner: "user",
      state: "active",
      ...own,
    };
  }
  if (choice.account.kind === "agent" && agentConnection !== null) {
    return {
      subject: { kind: "agent", agentId },
      owner: "agent",
      ...agentConnection,
    };
  }
  if (
    choice.account.kind === "workspace" &&
    connection !== null &&
    connection.state !== "none"
  ) {
    return {
      subject: WORKSPACE_MCP_WORKSPACE,
      owner: "workspace",
      state: connection.state,
      generation: connection.generation,
      authKind: state.authKind,
      tools: state.tools,
      toolBlocks: state.toolBlocks,
      unlisted: state.unlisted,
      reads: state.reads,
    };
  }
  return null;
}

/** The used connection's mark on the server's sessions, no one's name in it. */
export const usedConnectionMark = (
  serverId: string,
  {
    subject,
    generation,
  }: Pick<WorkspaceMcpUsedConnection, "subject" | "generation">,
) =>
  createHash("sha256")
    .update(
      JSON.stringify([serverId, workspaceMcpSubjectRef(subject), generation]),
    )
    .digest("hex")
    .slice(0, 16);

/** The used connection as a `call_mcp` receipt names it. */
export const usedConnectionResult = (used: WorkspaceMcpUsedConnection) => ({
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
export function ownAccountUnusedResult(
  unused: WorkspaceMcpSessionState["ownAccountUnused"],
  used: WorkspaceMcpUsedConnection,
  tool: string,
) {
  const told =
    unused?.reason === "sign_in_again" ||
    (unused?.reason === "not_connected" &&
      used.owner === "agent" &&
      unused.writes.includes(tool));
  return told ? { own_account_unused: unused.reason } : {};
}
