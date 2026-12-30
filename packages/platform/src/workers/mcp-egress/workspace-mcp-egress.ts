import { randomUUID } from "node:crypto";
import { mcpPartUrl } from "@werft-ai/contracts";
import { type AgentError, agentError } from "@werft-ai/contracts/agent-error";
import {
  type SessionToolsGate,
  SHARED_TOOLS_ERRORS,
} from "../../access-control/index.ts";
import type { EgressUpstream } from "../../catalog/index.ts";
import {
  decideMcpCall,
  MCP_TOOL_METHODS,
  WorkspaceMcpRemoteError,
  type WorkspaceMcpSubject,
} from "../../extensions/index.ts";
import {
  attemptRequesterRefusal,
  refusedCallActor,
} from "../attempt-requesters.ts";
import type {
  WorkspaceMcpConnectionOwner,
  WorkspaceMcpEgressStore,
  WorkspaceMcpRefusalReason,
  WorkspaceMcpRefusalRecord,
  WorkspaceMcpSessionState,
} from "../ports/workspace-mcp-egress.ts";
import {
  PRIVATE_UPSTREAM_REFUSALS,
  type PrivateUpstreamGate,
  PUBLIC_UPSTREAM_UNDECIDED,
  type PublicUpstreamGate,
  publicDenied,
  publicDenyAsked,
  registeredUpstream,
} from "../private-upstream.ts";
import { type McpConfirmDeps, useMcpAnswer } from "./mcp-confirm.ts";
import {
  ownAccountUnusedResult,
  usedConnectionMark,
  usedConnectionResult,
  usedMcpConnection,
  type WorkspaceMcpConnectionDeps,
  type WorkspaceMcpUsedConnection,
} from "./mcp-connection.ts";
import {
  forbidden,
  type McpEgressDecision,
  type McpEgressRequest,
  methodNotRouted,
  recordAndRefuse,
  refuseMcpCall,
  uuidV5,
} from "./mcp-egress.ts";

/**
 * A workspace remote MCP server's route,
 * decided on every exchange from the rows as they are: the server the
 * session started with is still in its workspace and on for the agent, its
 * connection is active, the JSON-RPC method is a tool call's, and a called
 * tool is in the stored list less every deny. The token's binding is not
 * compared: one token serves every server of the attempt.
 */

/** What control-host sends a server's calls with (`credentialFor`). */
export type WorkspaceMcpCallCredential =
  | { kind: "none" }
  | { kind: "bearer"; token: string }
  | { kind: "oauth"; accessToken: string };

const REFUSAL_MESSAGES: Record<WorkspaceMcpRefusalReason, string> = {
  workspace_server_unavailable:
    "The workspace MCP server is gone, moved, or no longer on for this agent",
  oauth_needs_reauth:
    "The workspace MCP server has to be connected again by a workspace owner",
  credential_unavailable:
    "The workspace MCP server has no credential to call it with",
  egress_proxy_outdated:
    "The egress proxy is older than the API and cannot reach this server; upgrade the proxy",
  shared_tools_workspace_off: agentError("SHARED_CHANNEL_TOOLS_OFF").message,
  shared_tools_channel_off: agentError("SHARED_CHANNEL_TOOLS_OFF").message,
  shared_tools_unconfirmed: agentError("SHARING_UNCONFIRMED").message,
  mcp_place_external:
    "Workspace MCP servers are not called for a turn a Slack guest or a person of another organization asked for",
  mcp_place_unconfirmed:
    "Workspace MCP servers are not called until Slack says who asked for the turn",
  attempt_outside_requester:
    "Workspace MCP servers are not called for now: a guest, or someone who could not be confirmed, took part in this work",
  session_outside_requester:
    "Workspace MCP servers are not called while the agent carries on by itself: a guest, or someone who could not be confirmed, took part in this work",
  attempt_no_turn:
    "Workspace MCP servers' tools are not called before the session's worker has taken a turn",
  address_not_allowed:
    "The workspace MCP server now resolves to one of the installation's own addresses, or to one it may not reach; a workspace owner has to check where its name points",
};

/** `oauth_needs_reauth` where the agent's own connection is the call's. */
const AGENT_NEEDS_REAUTH =
  "The agent's own connection to the MCP server has to be connected again by a manager of the agent";

/**
 * The code of a refusal an egress proxy from before `agent` has words for;
 * undefined for one it tells by its receipt alone.
 */
function toldCode(
  why: WorkspaceMcpRefusalReason,
  owner: WorkspaceMcpConnectionOwner | undefined,
): string | undefined {
  switch (why) {
    case "attempt_outside_requester":
    case "session_outside_requester":
    case "workspace_server_unavailable":
    case "credential_unavailable":
      return why;
    case "oauth_needs_reauth":
      return owner === "agent" || owner === "workspace"
        ? `${owner}_account_needs_reauth`
        : "credential_unavailable";
    default:
      return undefined;
  }
}

/** What the agent is told of a refusal, whoever's account it was for. */
function toldOf(
  why: WorkspaceMcpRefusalReason,
  owner: WorkspaceMcpConnectionOwner | undefined,
): AgentError {
  const byOwner = { who: "workspace_owner", where: "workspace_mcp" } as const;
  switch (why) {
    case "shared_tools_workspace_off":
    case "shared_tools_channel_off":
    case "shared_tools_unconfirmed":
      return agentError(SHARED_TOOLS_ERRORS[why]);
    case "mcp_place_external":
    case "mcp_place_unconfirmed":
    case "attempt_outside_requester":
    case "session_outside_requester":
      return agentError("GUEST_TOOK_PART");
    case "attempt_no_turn":
      return agentError("NO_TURN_YET");
    case "oauth_needs_reauth":
      if (owner === "agent") return agentError("MCP_SIGN_IN_EXPIRED");
      return owner === "workspace"
        ? agentError("MCP_SIGN_IN_EXPIRED", byOwner)
        : agentError("MCP_ACCOUNT_UNAVAILABLE");
    case "credential_unavailable":
      return agentError("MCP_ACCOUNT_UNAVAILABLE");
    case "address_not_allowed":
      return agentError("MCP_SERVER_UNAVAILABLE", byOwner);
    case "egress_proxy_outdated":
      return agentError("MCP_SERVER_UNAVAILABLE", { who: "operator" });
    case "workspace_server_unavailable":
      return agentError("MCP_SERVER_UNAVAILABLE");
  }
}

/** What would have the agent's connection used, when it has one. */
const agentAccountTodoOf = ({
  agentConnection,
  audience,
}: Pick<WorkspaceMcpSessionState, "agentConnection" | "audience">) =>
  agentConnection !== null &&
  audience !== null &&
  "todo" in audience &&
  audience.todo !== undefined
    ? { agent_account_todo: audience.todo }
    : {};

export type WorkspaceMcpEgressDeps = WorkspaceMcpConnectionDeps & {
  store: WorkspaceMcpEgressStore;
  /** Refreshed first when near expiry; null when there is none to use. */
  credentialFor: (
    workspaceId: string,
    serverId: string,
    subject: WorkspaceMcpSubject,
  ) => Promise<WorkspaceMcpCallCredential | null>;
  /**
   * The installation's own hosts for a server registered as private. Absent,
   * such a server is refused.
   */
  privateUpstream?: PrivateUpstreamGate;
  /**
   * A server registered as public, judged again on every exchange: what it
   * resolves to now is none of the installation's own hosts. Absent, it is
   * left to the proxy's public rules.
   */
  publicUpstream?: PublicUpstreamGate;
  tools: SessionToolsGate;
  /** Absent, no call may carry a person's answer. */
  confirms?: McpConfirmDeps;
  onReceiptError?: (error: unknown) => void;
};

export function createWorkspaceMcpEgress(deps: WorkspaceMcpEgressDeps) {
  const { store } = deps;
  /** Null when the route is not one of the session's workspace servers. */
  return async function decide(
    fenced: { sessionId: string; attemptId: string },
    request: McpEgressRequest,
  ): Promise<McpEgressDecision | null> {
    // First: it may wait for Slack, and who takes part is read as of after.
    const tools = await deps.tools({ sessionId: fenced.sessionId });
    const read = await store.sessionState({
      sessionId: fenced.sessionId,
      attemptId: fenced.attemptId,
      server: request.server,
    });
    if (read === null) return null;
    // Another organization reads what comes back: the workspace's connection
    // or none, whatever own ones the agent or its person has.
    const state =
      tools.refused === null && tools.shared
        ? {
            ...read,
            agentConnection: null,
            personConnection: null,
            ownAccountUnused: null,
          }
        : read;

    let used: WorkspaceMcpUsedConnection | null = null;
    const refuse = async (
      why: WorkspaceMcpRefusalReason,
      forRequester = false,
    ): Promise<McpEgressDecision> => {
      const status = request.regrant ? "unknown" : "failed";
      const called =
        request.rpc.method === "tools/call" ? request.rpc.tool : null;
      const connection =
        used === null
          ? { connection_generation: state.connection?.generation ?? null }
          : usedConnectionResult(used);
      const receiptId = uuidV5(
        JSON.stringify([
          fenced.attemptId,
          request.server,
          state.serverId,
          connection,
          why,
          state.turnId,
          status,
          // One of its own beside the turn's refused connecting: only a
          // call is told to who asked.
          ...(called === null ? [] : ["tools/call"]),
        ]),
      );
      const refused = await recordAndRefuse<
        WorkspaceMcpRefusalRecord["result"]
      >(
        store,
        {
          id: receiptId,
          code: "CREDENTIAL_UNBOUND",
          ownerId: state.ownerId,
          sessionId: fenced.sessionId,
          turnId: state.turnId,
          status,
          actor: refusedCallActor(why, state.actor),
          result: {
            attempt_id: fenced.attemptId,
            agent_id: state.agentId,
            release_id: state.releaseId,
            server_id: request.server,
            workspace_server_id: state.serverId,
            ...connection,
            ...(called === null ? {} : { tool: called }),
            reason: why,
            ...(used === null && why === "credential_unavailable"
              ? agentAccountTodoOf(state)
              : {}),
            ...(forRequester ? { for_requester: true } : {}),
            ...state.routine,
          },
          message:
            why === "oauth_needs_reauth" && used?.owner === "agent"
              ? AGENT_NEEDS_REAUTH
              : REFUSAL_MESSAGES[why],
        },
        toldOf(why, used?.owner),
        deps,
      );
      const reasonCode = toldCode(why, used?.owner);
      return refused.kind === "refused" && reasonCode !== undefined
        ? { ...refused, reasonCode }
        : refused;
    };

    // Before anything of the server is read: no exchange at all where a guest
    // takes part or the channel keeps connected tools off, or where that is
    // not known. Before the first turn the engine only connects and lists what
    // it may call.
    const forRequesters = attemptRequesterRefusal(state, {
      connecting: request.rpc.method !== "tools/call",
    });
    if (forRequesters !== null) return refuse(forRequesters, true);
    if (tools.refused !== null) return refuse(tools.refused);
    if (!state.available || state.url === null || state.connection === null) {
      return refuse("workspace_server_unavailable");
    }
    // The registered address, or the other server of it the route names.
    const url = mcpPartUrl(state.url, request.part);
    if (url === null) return refuse("workspace_server_unavailable");
    // One connection per exchange, chosen before anything goes out: whatever
    // the server answers, the call is not sent again on another's.
    const chosen = await usedMcpConnection(state, deps);
    if (chosen === null) return refuse("credential_unavailable");
    used = chosen;
    if (chosen.state === "needs_reauth") return refuse("oauth_needs_reauth");
    const { method, tool } = request.rpc;
    const account = usedConnectionMark(state.serverId, chosen);
    // A session begun on another account is not gone on with on this one:
    // the proxy begins a new one and asks again. Nothing was refused, so no
    // receipt. A call already under way ends on the account it went out on,
    // but what only listens (no method) is not left open on that one.
    if (
      request.sessionAccount !== undefined &&
      request.sessionAccount !== account &&
      !(request.regrant && method !== null)
    ) {
      return {
        kind: "refused",
        status: 403,
        code: "FORBIDDEN",
        message: "The MCP session was begun on another account",
        reasonCode: "mcp_session_moved",
      };
    }
    const verdict = decideMcpCall({
      server: request.server,
      rpc: request.rpc,
      rule: { methods: MCP_TOOL_METHODS, tools: chosen.tools },
    });
    if (verdict !== "allowed") {
      const named = `mcp__${request.server}__${tool}`;
      return refuseMcpCall(
        store,
        state,
        fenced,
        request,
        {
          reason: verdict,
          ...(verdict === "method_not_routed"
            ? methodNotRouted(method)
            : {
                message: chosen.unlisted?.includes(named)
                  ? "The MCP server does not offer this tool to the account this call uses now"
                  : "The workspace does not allow this MCP tool",
                agent: agentError("MCP_TOOL_NOT_ALLOWED"),
              }),
          blockedBy: tool === null ? undefined : chosen.toolBlocks[named],
        },
        deps,
      );
    }
    // Told nothing of what goes into the tool by a proxy that cannot say it.
    if (
      state.ofAssistant === true &&
      method === "tools/call" &&
      !request.regrant &&
      request.toolInput !== true
    ) {
      return refuse("egress_proxy_outdated");
    }
    const at = new URL(url);
    let mark: Pick<EgressUpstream, "allow" | "deny"> | null = null;
    if (state.network === "private") {
      // Marked, with the installation's own hosts to deny, for a proxy that
      // keeps to it; nothing else opens it. Told before the credential is
      // read or a call recorded.
      const out =
        deps.privateUpstream === undefined
          ? "egress_proxy_outdated"
          : await registeredUpstream(
              { url, headers: [] },
              "private",
              request.registeredPrivateUpstream === true,
              deps.privateUpstream,
            );
      if (out === "egress_proxy_outdated") return refuse(out);
      if (out === "private_deny_unavailable") {
        return {
          kind: "unavailable",
          reasonCode: out,
          message: PRIVATE_UPSTREAM_REFUSALS[out],
        };
      }
      if (out.allow === "private") {
        mark = { allow: "private", deny: out.deny ?? [] };
      }
    } else if (request.registeredUpstream !== true) {
      // A proxy from before the mark holds the upstream to lists of its
      // own, which no setting fills: refused here instead, with a reason the
      // operator reads in the receipt.
      return refuse("egress_proxy_outdated");
    }
    // A server keeps the mark of the network it was registered on; one from
    // before the column is held to the public rules when it is https.
    const publicHttps =
      mark === null &&
      (state.network === "public" ||
        (state.network === null && at.protocol === "https:"));
    // Under the public rules the installation's own hosts go along, for a
    // proxy that reads them: its lookup of the name may answer otherwise
    // than the judgment's. Asked beside the judgment, told before the
    // credential is read.
    const asked = publicHttps
      ? publicDenyAsked(
          request.registeredPublicDeny === true,
          deps.privateUpstream,
        )
      : undefined;
    if (state.network === "public" && deps.publicUpstream !== undefined) {
      // Registered public is no verdict for good: the name may since answer
      // with one of the installation's own addresses, which the proxy's
      // public rules would let through. Told before the credential is read
      // (a refresh would send to it) or a call recorded.
      const judged = await deps.publicUpstream.judge(url);
      if (judged === "address_not_allowed") return refuse(judged);
      if (judged !== "public") {
        return {
          kind: "unavailable",
          reasonCode: judged,
          message: PUBLIC_UPSTREAM_UNDECIDED[judged],
        };
      }
    }
    let deny: readonly string[] | undefined;
    if (publicHttps) {
      const fenced = await publicDenied({ url, headers: [] }, asked);
      if (fenced === "installation_hosts_pending") {
        return {
          kind: "unavailable",
          reasonCode: fenced,
          message: PUBLIC_UPSTREAM_UNDECIDED[fenced],
        };
      }
      deny = fenced.deny;
    }
    let credential: WorkspaceMcpCallCredential | null;
    try {
      credential = await deps.credentialFor(
        state.workspaceId,
        state.serverId,
        chosen.subject,
      );
    } catch (error) {
      // A refresh held for where its token endpoint would go: nothing was
      // sent, and the call is refused, or held, for the same reason.
      if (!(error instanceof WorkspaceMcpRemoteError)) throw error;
      if (error.reason === "address_not_allowed") return refuse(error.reason);
      if (error.reason === "installation_hosts_pending") {
        return {
          kind: "unavailable",
          reasonCode: error.reason,
          message: PUBLIC_UPSTREAM_UNDECIDED[error.reason],
        };
      }
      throw error;
    }
    if (credential === null) return refuse("credential_unavailable");
    const token =
      credential.kind === "none"
        ? null
        : credential.kind === "bearer"
          ? credential.token
          : credential.accessToken;
    const named = `mcp__${request.server}__${tool}`;
    const reads = tool !== null && chosen.reads?.includes(named) === true;
    if (method === "tools/call" && tool !== null && !request.regrant) {
      // Last before the call goes out, so an answer is used up by the call
      // it lets through and by nothing refused above.
      if (
        request.confirm !== undefined &&
        (deps.confirms === undefined ||
          !(await useMcpAnswer(deps.confirms, fenced, {
            server: request.server,
            url: state.url,
            reply: request.confirm,
            mark: account,
          })))
      ) {
        return {
          kind: "refused",
          status: 403,
          code: "FORBIDDEN",
          message:
            "No person gave this answer to the MCP server for this call, or a call has used it",
          reasonCode: "mcp_answer_not_given",
          agent: agentError("MCP_NOT_CONFIRMED", {
            next: "ask_person",
            fill: {
              why: "The answer sent with it is nobody's to this call, or a call has used it",
            },
          }),
        };
      }
      const recorded = await store.recordCall({
        // An answer used up above is its person's allow for this very call.
        ...(state.ofAssistant === true &&
        !reads &&
        request.confirm === undefined
          ? {
              write: {
                tool: named,
                inputHash: request.inputHash ?? null,
                exchangeId: request.exchangeId,
              },
            }
          : {}),
        id: randomUUID(),
        ownerId: state.ownerId,
        sessionId: fenced.sessionId,
        turnId: state.turnId,
        actor: state.actor,
        ...(request.given === undefined ? {} : { given: request.given }),
        result: {
          attempt_id: fenced.attemptId,
          agent_id: state.agentId,
          release_id: state.releaseId,
          server_id: request.server,
          workspace_server_id: state.serverId,
          ...usedConnectionResult(chosen),
          ...ownAccountUnusedResult(state.ownAccountUnused, chosen, tool),
          tool,
          place: state.answersIn,
          ...(state.recoveredBy === undefined
            ? {}
            : { recovered_by: state.recoveredBy }),
          ...state.routine,
        },
      });
      // Fenced out since the token was judged: nothing was recorded, and
      // nothing goes upstream, as for a token whose attempt lost its session.
      if (recorded === "fenced") {
        return forbidden(
          "The attempt this token belongs to no longer owns its session",
          agentError("STALE_EPOCH"),
        );
      }
      if (recorded === "not_allowed") {
        return {
          kind: "refused",
          status: 403,
          code: "FORBIDDEN",
          message: "The person has not allowed this very call",
          reasonCode: "write_not_allowed",
          agent: agentError("MCP_WRITE_NOT_ALLOWED"),
        };
      }
      // Reconnected since the state was read: the credential may be the
      // new connection's, which the receipt would not name.
      if (recorded === "reconnected") {
        return refuse("credential_unavailable");
      }
    }
    return {
      kind: "granted",
      ...(reads ? { reads: true as const } : {}),
      upstream: {
        url: `${at.origin}${at.pathname}`,
        // As registered: the proxy would trim a trailing slash from `url`
        // and refuses a query in it.
        target: `${at.pathname}${at.search}`,
        account,
        // A server that takes no credential gets no Authorization at all; the
        // proxy drops the one the worker sent it.
        headers: token === null ? [] : [["authorization", `Bearer ${token}`]],
        ...(mark !== null
          ? mark
          : publicHttps
            ? {
                allow: "public_https" as const,
                ...(deny === undefined ? {} : { deny }),
              }
            : {}),
      },
    };
  };
}
