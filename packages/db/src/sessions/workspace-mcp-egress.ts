import {
  type AgentAccountOff,
  type AgentId,
  canonicalJsonOfJson,
  LEGACY_WORKER_MCP_SERVERS,
  type McpRefusal,
  mcpBrandOf,
  SESSION_WORKSPACE_MCP_SERVERS_MAX,
  type UserId,
  type WorkspaceMcpLeftOut,
  type WorkspaceMcpStart,
  workspaceMcpStartSchema,
} from "@werft-ai/contracts";
import {
  blockedWorkspaceMcpTools,
  deniedMcpTools,
  type McpCallRefusalRecord,
  type McpRefusalCap,
  type McpRefusedResult,
  mcpToolKind,
  type SessionMcpServersReader,
  type SessionPlaceOf,
  type SessionToolsPlace,
  type SessionWorkspaceMcp,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  visibleMcpTools,
  type WorkspaceMcpCallableTools,
  type WorkspaceMcpCallOutcome,
  type WorkspaceMcpCallRecord,
  type WorkspaceMcpEgressStore,
  type WorkspaceMcpRefusalRecord,
  type WorkspaceMcpServerRefusalRecord,
  type WorkspaceMcpSessionState,
  type WorkspaceMcpToolBlocker,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, eq, inArray } from "drizzle-orm";
import {
  isAssistantRelease,
  releaseMcpOf,
  releaseOfAssistant,
} from "../agents/index.ts";
import {
  agentBlockedToolsOf,
  checkedServer,
  listedTo,
  noteSeenTools,
  toolRulesOf,
  workspaceMcpTurnedOff,
} from "../extensions/index.ts";
import {
  actorOf,
  attemptReadsOnly,
  causeOfTurn,
  routineOfTurn,
  sessionGitHubMcpOf,
} from "../github/index.ts";
import type { MemoryReaders } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  sessions,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { spendAssistantWrite } from "./assistant-writes.ts";
import {
  attemptAskedInside,
  attemptRequestersOf,
  attemptTurnsOf,
  recovererOf,
} from "./attempt-requesters.ts";
import { holdAttemptFence } from "./fence.ts";
import { recordMcpRefusal } from "./mcp-egress.ts";
import { insertReceipt, unlinkedReceipt } from "./receipt-writes.ts";
import { mentionIdOf } from "./request-places.ts";
import {
  allowedBeforeConnecting,
  ownAccountHolder,
  sessionMcpAudience,
  userSubjectOf,
} from "./session-mcp-audience.ts";
import { serversAllowedInThread } from "./thread-attachment.ts";

/** A stored snapshot this image cannot read names no server. */
function snapshotOf(value: unknown): WorkspaceMcpStart["servers"] {
  return workspaceMcpStartSchema.safeParse(value).data?.servers ?? [];
}

/** The servers the session goes without, for its claim to tell, and why. */
const sessionMcpGoneWithoutOf = (session: { workspaceMcpStart: unknown }) => ({
  workspaceMcpLeftOut: sessionWorkspaceMcpLeftOutOf(session),
  signInAgain: sessionSignInAgainOf(session),
  agentAccountOff: sessionAgentAccountOffOf(session),
});

/** The servers its person has to sign in to again for the session to have. */
const sessionSignInAgainOf = (session: {
  workspaceMcpStart: unknown;
}): string[] =>
  (
    workspaceMcpStartSchema.safeParse(session.workspaceMcpStart).data
      ?.sign_in_again ?? []
  ).map(({ name }) => name);

/** The servers only the agent's own account would do for, and what would. */
function sessionAgentAccountOffOf(session: {
  workspaceMcpStart: unknown;
}): Pick<AgentAccountOff, "name" | "todo">[] | undefined {
  return workspaceMcpStartSchema
    .safeParse(session.workspaceMcpStart)
    .data?.agent_account_off?.map(({ name, todo }) => ({ name, todo }));
}

/**
 * Whether two snapshots give a session the same servers and tools, and name
 * the same ones it has no account for: that is told as a worker starts.
 * What they left out is apart: only a claim's notice reads it, and no worker
 * runs it.
 */
export function sameWorkspaceMcpServers(a: unknown, b: unknown): boolean {
  const [one, other] = [a, b].map((workspaceMcpStart) =>
    canonicalJsonOfJson([
      snapshotOf(workspaceMcpStart),
      sessionSignInAgainOf({ workspaceMcpStart }),
      sessionAgentAccountOffOf({ workspaceMcpStart }) ?? [],
    ]),
  );
  return one === other;
}

/** The servers the session's snapshot left out, for its claim to tell. */
export function sessionWorkspaceMcpLeftOutOf(session: {
  workspaceMcpStart: unknown;
}): WorkspaceMcpLeftOut | undefined {
  const leftOut = workspaceMcpStartSchema.safeParse(session.workspaceMcpStart)
    .data?.left_out;
  return leftOut === undefined || leftOut.length === 0 ? undefined : leftOut;
}

/**
 * Why a worker that announced less cannot take the session's claim: its
 * workspace servers (`servers`, as claimed) need `workspace_mcp`, more than
 * LEGACY_WORKER_MCP_SERVERS need `workspace_mcp_wide`, and more than
 * SESSION_WORKSPACE_MCP_SERVERS_MAX, or servers left out to be told, need
 * `workspace_mcp_ordered`. Each is a wait for another worker, never a refusal.
 */
export function workspaceMcpUncarried(
  worker: {
    workspaceMcp?: true;
    workspaceMcpWide?: true;
    workspaceMcpOrdered?: true;
  },
  session: { workspaceMcpStart: unknown },
  servers: readonly unknown[],
):
  | { outcome: "workspace_mcp_unsupported" }
  | { outcome: "workspace_mcp_wide_unsupported" }
  | { outcome: "workspace_mcp_ordered_unsupported" }
  | null {
  if (worker.workspaceMcp !== true && servers.length > 0) {
    return { outcome: "workspace_mcp_unsupported" };
  }
  if (
    worker.workspaceMcpWide !== true &&
    servers.length > LEGACY_WORKER_MCP_SERVERS
  ) {
    return { outcome: "workspace_mcp_wide_unsupported" };
  }
  if (
    worker.workspaceMcpOrdered !== true &&
    (servers.length > SESSION_WORKSPACE_MCP_SERVERS_MAX ||
      sessionWorkspaceMcpLeftOutOf(session) !== undefined)
  ) {
    return { outcome: "workspace_mcp_ordered_unsupported" };
  }
  return null;
}

/** The release's own MCP denies: its `deny` pins and snapshot `mcp_deny`. */
async function releaseDenyOf(
  executor: Database,
  releaseId: string,
): Promise<{ agentId: string; deny: string[] } | null> {
  const release = await releaseMcpOf(executor, releaseId);
  if (release === null) return null;
  return {
    agentId: release.agentId,
    deny: [...release.deny, ...deniedMcpTools(release.perTool)],
  };
}

/**
 * The workspace servers a claimed session started with, at the snapshot's
 * URL with its tools less the release's denies; a server left with none is
 * not claimed. A server deleted or moved since stays, for its egress to
 * refuse: the checkpoint fingerprint names every entry, so every claim of
 * the session hands the worker the same ones until a turn boundary takes the
 * snapshot again (`followActiveRelease`). A snapshot without URLs takes
 * each from the row, and leaves out a server deleted since.
 */
export async function sessionWorkspaceMcpOf(
  executor: Database,
  session: {
    agentReleaseId: string | null;
    workspaceId: string | null;
    workspaceMcpStart: unknown;
  },
): Promise<SessionWorkspaceMcp[]> {
  const snapshot = snapshotOf(session.workspaceMcpStart);
  if (
    snapshot.length === 0 ||
    session.agentReleaseId === null ||
    session.workspaceId === null
  ) {
    return [];
  }
  const release = await releaseDenyOf(executor, session.agentReleaseId);
  if (release === null) return [];
  const unkept = snapshot.filter((server) => server.url === undefined);
  const rows =
    unkept.length === 0
      ? []
      : await executor
          .select({ id: workspaceMcpServers.id, url: workspaceMcpServers.url })
          .from(workspaceMcpServers)
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, session.workspaceId),
              inArray(
                workspaceMcpServers.id,
                unkept.map((server) => server.id),
              ),
              notDeleted(workspaceMcpServers),
              checkedServer,
            ),
          );
  const urls = new Map(rows.map((row) => [row.id, row.url]));
  return snapshot.flatMap((server) => {
    const url = server.url ?? urls.get(server.id);
    const tools = visibleMcpTools(server.name, server.tools, release.deny);
    return url === undefined || tools.length === 0
      ? []
      : [
          {
            releaseId: session.agentReleaseId as string,
            serverId: server.id,
            name: server.name,
            url,
            tools,
          },
        ];
  });
}

/**
 * As `sessionWorkspaceMcpOf`, for the claim: the assistant's also name the
 * tools its person is asked about before every call, which is each one not
 * marked read-only on the connection a call would use. The route judges the
 * call itself on what is marked then.
 */
async function claimedWorkspaceMcpOf(
  db: Database,
  session: Parameters<typeof sessionWorkspaceMcpOf>[1] & {
    createdByUserId: string | null;
  },
): Promise<SessionWorkspaceMcp[]> {
  const servers = await sessionWorkspaceMcpOf(db, session);
  const { agentReleaseId, createdByUserId } = session;
  if (
    servers.length === 0 ||
    agentReleaseId === null ||
    !(await isAssistantRelease(db, agentReleaseId))
  ) {
    return servers;
  }
  const rows = await db
    .select({
      id: workspaceMcpServers.id,
      tools: workspaceMcpServers.tools,
      toolDefault: workspaceMcpServers.toolDefault,
      toolChoices: workspaceMcpServers.toolChoices,
      toolsReadOnly: workspaceMcpServers.toolsReadOnly,
      toolsHintsReadAt: workspaceMcpServers.toolsHintsReadAt,
      toolsReadAt: workspaceMcpServers.toolsReadAt,
      toolsIncomplete: workspaceMcpServers.toolsIncomplete,
      toolsOff: workspaceMcpServers.toolsOff,
    })
    .from(workspaceMcpServers)
    .where(
      inArray(
        workspaceMcpServers.id,
        servers.map(({ serverId }) => serverId),
      ),
    );
  return Promise.all(
    servers.map(async (server) => {
      const row = rows.find(({ id }) => id === server.serverId);
      const own =
        createdByUserId === null
          ? null
          : await ownConnectionOf(
              db,
              server.serverId,
              userSubjectOf(createdByUserId),
            );
      const rules =
        row === undefined
          ? { readOnly: [] }
          : toolRulesOf(own?.state === "active" ? listedTo(row, own) : row);
      const prefix = `mcp__${server.name}__`;
      return {
        ...server,
        asks: server.tools.filter(
          (tool) => mcpToolKind(rules, tool.slice(prefix.length)) === "write",
        ),
      };
    }),
  );
}

/** What a claim is told of the session's MCP servers. */
export const claimedMcpFieldsOf = async (
  db: Database,
  session: Parameters<typeof claimedWorkspaceMcpOf>[1] &
    Parameters<typeof sessionGitHubMcpOf>[1],
) => ({
  workspaceMcp: await claimedWorkspaceMcpOf(db, session),
  ...sessionMcpGoneWithoutOf(session),
  githubMcp: await sessionGitHubMcpOf(db, session),
});

type SessionPlaceInput = {
  sessionId: string;
  agentId: string;
  parentConversationId: string | null;
};

/** A session's, or none yet for one about to be made: no thread to read. */
type SessionPlaceChannelsInput = Omit<SessionPlaceInput, "sessionId"> & {
  sessionId: string | null;
};

/** A channel of a session's place, to ask Slack about. */
export type SessionPlaceChannel = {
  workspaceId: string;
  agentId: string;
  installationId: string | null;
  teamId: string | null;
  channelId: string | null;
  surfaceKind: string | null;
  externalShared: boolean;
  externalSharedAt: Date | null;
  /** The channel's switch: `paused` is on, and stopped for a guest. */
  agentAccount: "on" | "off" | "paused";
};

/**
 * Where a session's answers land, read by the Slack side: the threads it is
 * linked to and the channel of its parent conversation. `channelsEverIn` are
 * those of every thread it was in, left since or not, whose words it holds;
 * `channelsAnsweredNow` only those its answers still go to. `audiences` says
 * who reads each of the former, now, for the agent's memory, and
 * `readByMembersOnly` whether all who read one channel are known to be of the
 * company, as last heard. `place` is who reads there: `stale` once Slack's
 * word that no other organization does is older than it holds.
 */
export type SessionPlaceParticipation = MemoryReaders & {
  place: (
    db: Database,
    input: SessionPlaceInput,
  ) => Promise<"internal" | "external" | "unconfirmed" | "stale">;
  tools: (
    db: Database,
    input: SessionPlaceChannelsInput,
  ) => Promise<SessionToolsPlace>;
  channelsEverIn: (
    db: Database,
    input: SessionPlaceChannelsInput,
  ) => Promise<SessionPlaceChannel[]>;
  channelsAnsweredNow: (
    db: Database,
    input: SessionPlaceInput,
  ) => Promise<SessionPlaceChannel[]>;
  readByMembersOnly: (
    db: Database,
    channel: Pick<SessionPlaceChannel, "installationId" | "channelId">,
  ) => Promise<boolean>;
};

/**
 * Null for a session with no agent, which has no place. A session about to be
 * made under a conversation has its conversation's.
 */
async function placeInputOf(
  db: Database,
  of: SessionPlaceOf,
): Promise<SessionPlaceChannelsInput | null> {
  if (!("sessionId" in of)) return { sessionId: null, ...of };
  const { sessionId } = of;
  const [session] = await db
    .select({
      releaseId: sessions.agentReleaseId,
      parentConversationId: sessions.parentConversationId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  if (session === undefined || session.releaseId === null) return null;
  const release = await releaseDenyOf(db, session.releaseId);
  return release === null
    ? null
    : {
        sessionId,
        agentId: release.agentId,
        parentConversationId: session.parentConversationId,
      };
}

/** The channels of a session's place. */
export async function sessionPlaceChannelsOf(
  db: Database,
  participation: Pick<SessionPlaceParticipation, "channelsEverIn">,
  of: SessionPlaceOf,
): Promise<SessionPlaceChannel[]> {
  const input = await placeInputOf(db, of);
  return input === null ? [] : participation.channelsEverIn(db, input);
}

/** Whether a session's place lets it use connected tools. */
export async function sessionToolsPlaceOf(
  db: Database,
  participation: Pick<SessionPlaceParticipation, "tools">,
  of: SessionPlaceOf,
): Promise<SessionToolsPlace> {
  const input = await placeInputOf(db, of);
  return input === null ? "open" : participation.tools(db, input);
}

const agentSubjectOf = (agentId: string) =>
  workspaceMcpSubjectRef({ kind: "agent", agentId: agentId as AgentId });

/** The subject of the connection a call's receipt names. */
export function usedSubjectOf(
  used: Pick<
    WorkspaceMcpCallRecord["result"],
    "connection_owner" | "agent_id" | "connection_user_id"
  >,
): string {
  if (used.connection_owner === "workspace") return SUBJECT;
  if (used.connection_owner === "agent") return agentSubjectOf(used.agent_id);
  if (used.connection_user_id === undefined) throw new Error("whose account?");
  return userSubjectOf(used.connection_user_id);
}

/** An agent's or a person's own connection to the server; null for none. */
async function ownConnectionOf(
  db: Database,
  serverId: string,
  subject: string,
) {
  const [row] = await db
    .select({
      state: workspaceMcpConnections.state,
      generation: workspaceMcpConnections.generation,
      authKind: workspaceMcpConnections.authKind,
      toolList: workspaceMcpConnections.toolList,
    })
    .from(workspaceMcpConnections)
    .where(
      and(
        eq(workspaceMcpConnections.serverId, serverId),
        eq(workspaceMcpConnections.subject, subject),
      ),
    )
    .limit(1);
  if (row === undefined || row.state === "none" || row.authKind === null) {
    return null;
  }
  const { state, authKind } = row;
  return { ...row, state, authKind };
}

type ListedServer = Parameters<typeof toolRulesOf>[0] & {
  tools: readonly { name: string }[];
};

/**
 * What a call may name on a connection the server lists `listed` to: of the
 * tools the session started with, those still listed, less every deny source.
 * The rules are those of now, not as the session started: a tool blocked since
 * is refused, whatever the snapshot listed. A look-around run (`readsOnly`)
 * reads only, whatever an owner allowed: a tool the server did not mark
 * read-only is refused in its turn and for as long as the attempt that ran it
 * lasts. So is one of GitHub's own server in a turn a comment there asked for
 * (`onGitHub`): what that writes is the App's, which calls no agent.
 */
function callableTools(
  started: WorkspaceMcpStart["servers"][number],
  listed: ListedServer | undefined,
  by: {
    releaseDeny: readonly string[];
    agentBlocked: readonly string[];
    readsOnly: boolean;
    onGitHub: boolean;
  },
): WorkspaceMcpCallableTools {
  const prefix = `mcp__${started.name}__`;
  const stored = new Set((listed?.tools ?? []).map(({ name }) => name));
  const bare = (tool: string) => tool.slice(prefix.length);
  const kept = started.tools.filter((tool) => stored.has(bare(tool)));
  const rules = listed === undefined ? null : toolRulesOf(listed);
  const blocked: Map<string, WorkspaceMcpToolBlocker> =
    rules === null
      ? new Map()
      : blockedWorkspaceMcpTools(started.name, kept, rules, by.agentBlocked);
  const readsFor = by.readsOnly
    ? "look_around"
    : by.onGitHub
      ? "github_comment"
      : null;
  if (rules !== null && readsFor !== null) {
    for (const tool of kept) {
      if (!blocked.has(tool) && mcpToolKind(rules, bare(tool)) === "write") {
        blocked.set(tool, readsFor);
      }
    }
  }
  return {
    tools: visibleMcpTools(started.name, kept, by.releaseDeny, [
      ...blocked.keys(),
    ]),
    toolBlocks: Object.fromEntries(blocked),
    unlisted: started.tools.filter((tool) => !stored.has(bare(tool))),
    reads: kept.filter(
      (tool) => rules !== null && mcpToolKind(rules, bare(tool)) === "read",
    ),
  };
}

export function createPostgresWorkspaceMcpEgressStore(
  db: Database,
  participation: SessionPlaceParticipation,
  /**
   * Told of an exchange a turn was refused; answers what the person who
   * asked for the turn is told of it, null for nothing.
   */
  refused?: (
    db: Database,
    refused: { sessionId: string; turn: number; result: McpRefusedResult },
  ) => Promise<McpRefusal | null>,
): WorkspaceMcpEgressStore & SessionMcpServersReader {
  return {
    async sessionServers(sessionId) {
      const [session] = await db
        .select({
          agentReleaseId: sessions.agentReleaseId,
          workspaceId: sessions.workspaceId,
          workspaceMcpStart: sessions.workspaceMcpStart,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);
      return session === undefined ? [] : sessionWorkspaceMcpOf(db, session);
    },

    async sessionState(input): Promise<WorkspaceMcpSessionState | null> {
      const [session] = await db
        .select({
          ownerId: sessions.ownerId,
          workspaceId: sessions.workspaceId,
          agentReleaseId: sessions.agentReleaseId,
          createdByUserId: sessions.createdByUserId,
          createdByApiKeyId: sessions.createdByApiKeyId,
          workspaceMcpStart: sessions.workspaceMcpStart,
          parentConversationId: sessions.parentConversationId,
          ofAssistant: releaseOfAssistant(sessions.agentReleaseId),
        })
        .from(sessions)
        .where(eq(sessions.id, input.sessionId))
        .limit(1);
      if (
        !session ||
        session.agentReleaseId === null ||
        session.workspaceId === null
      ) {
        return null;
      }
      const { workspaceId } = session;
      const started = snapshotOf(session.workspaceMcpStart).find(
        (server) => server.name === input.server,
      );
      if (started === undefined) return null;
      const release = await releaseDenyOf(db, session.agentReleaseId);
      if (release === null) return null;
      const [row] = await db
        .select({
          name: workspaceMcpServers.name,
          url: workspaceMcpServers.url,
          network: workspaceMcpServers.network,
          tools: workspaceMcpServers.tools,
          toolDefault: workspaceMcpServers.toolDefault,
          toolChoices: workspaceMcpServers.toolChoices,
          toolsReadOnly: workspaceMcpServers.toolsReadOnly,
          toolsHintsReadAt: workspaceMcpServers.toolsHintsReadAt,
          toolsReadAt: workspaceMcpServers.toolsReadAt,
          toolsIncomplete: workspaceMcpServers.toolsIncomplete,
          toolsOff: workspaceMcpServers.toolsOff,
          authKind: workspaceMcpServers.authKind,
          state: workspaceMcpConnections.state,
          generation: workspaceMcpConnections.generation,
        })
        .from(workspaceMcpServers)
        .leftJoin(
          workspaceMcpConnections,
          and(
            eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
            eq(workspaceMcpConnections.subject, SUBJECT),
          ),
        )
        .where(
          and(
            eq(workspaceMcpServers.workspaceId, session.workspaceId),
            eq(workspaceMcpServers.id, started.id),
            notDeleted(workspaceMcpServers),
            checkedServer,
          ),
        )
        .limit(1);
      const turnedOff = await workspaceMcpTurnedOff(db, {
        agentId: release.agentId,
        serverId: started.id,
      });
      // The running turn is read once: the actor and the routine are those of
      // the turn the record names.
      const ran = await attemptTurnsOf(db, input);
      const { turnId, requesterSlackKind, attemptRequesters } =
        await attemptRequestersOf(db, input, ran);
      const cause =
        turnId === null
          ? null
          : await causeOfTurn(db, {
              sessionId: input.sessionId,
              turn: { sequence: Number(turnId) },
            });
      const agentBlocked = await agentBlockedToolsOf(db, release.agentId, [
        started.id,
      ]);
      const goesOn =
        ran.own.find((turn) => turn.status === "running") ?? ran.own.at(-1);
      const by = {
        onGitHub:
          row !== undefined &&
          mcpBrandOf(row.url) === "github" &&
          mentionIdOf(goesOn?.requesterAuth) !== null,
        releaseDeny: release.deny,
        agentBlocked: agentBlocked.get(started.id) ?? [],
        readsOnly: await attemptReadsOnly(db, {
          sessionId: input.sessionId,
          attemptId: input.attemptId,
          agentId: release.agentId,
        }),
      };
      const routine = await routineOfTurn(db, {
        sessionId: input.sessionId,
        agentId: release.agentId,
        cause,
      });
      const where = {
        sessionId: input.sessionId,
        agentId: release.agentId,
        parentConversationId: session.parentConversationId,
      };
      const answered = await participation.channelsAnsweredNow(db, where);
      const agentConnection = await ownConnectionOf(
        db,
        started.id,
        agentSubjectOf(release.agentId),
      );
      const holderId = session.createdByUserId;
      const holderConnection =
        holderId === null
          ? null
          : await ownConnectionOf(db, started.id, userSubjectOf(holderId));
      const audience =
        agentConnection === null && holderConnection === null
          ? null
          : await sessionMcpAudience(db, answered, {
              ...where,
              routine: cause?.kind === "routine",
              cause,
              askedInside: () =>
                attemptAskedInside(
                  db,
                  { workspaceId, agentId: release.agentId },
                  input.sessionId,
                  ran,
                ),
            });
      const holdsOwn =
        holderId !== null &&
        audience?.kind === "personal" &&
        (await ownAccountHolder(db, workspaceId, input.sessionId, ran)) ===
          holderId &&
        ((await serversAllowedInThread(db, input.sessionId))?.has(started.id) ??
          true);
      // One to be signed in to again is as none (`usedMcpConnection`).
      const persons =
        holdsOwn &&
        holderConnection?.state === "active" &&
        !(await allowedBeforeConnecting(db, {
          ...input,
          server: started,
          subject: userSubjectOf(holderId),
        }))
          ? { userId: holderId as UserId, ...holderConnection }
          : null;
      const ownAccountUnused = (() => {
        if (!holdsOwn) return null;
        if (holderConnection !== null) {
          return holderConnection.state === "needs_reauth"
            ? { reason: "sign_in_again" as const }
            : null;
        }
        const listed =
          row === undefined || agentConnection === null
            ? null
            : listedTo(row, agentConnection);
        const rules = listed && toolRulesOf(listed);
        return {
          reason: "not_connected" as const,
          writes: (listed?.tools ?? [])
            .map(({ name }) => name)
            .filter((tool) => rules && mcpToolKind(rules, tool) === "write"),
        };
      })();
      const callableOn = (own: NonNullable<typeof holderConnection>) =>
        callableTools(
          started,
          row === undefined ? undefined : listedTo(row, own),
          by,
        );
      return {
        ownerId: session.ownerId,
        workspaceId: session.workspaceId,
        agentId: release.agentId,
        releaseId: session.agentReleaseId,
        ofAssistant: session.ofAssistant,
        serverId: started.id,
        available:
          row !== undefined &&
          row.name === started.name &&
          (started.url === undefined || row.url === started.url) &&
          !turnedOff,
        url: row?.url ?? null,
        // The read above skips an unchecked one; the type cannot say so.
        network:
          row === undefined || row.network === "unchecked" ? null : row.network,
        connection:
          row === undefined
            ? null
            : {
                // The assistant calls with its person's own account or none:
                // only a server that takes no account is there without one.
                state:
                  session.ofAssistant && row.authKind !== "none"
                    ? "none"
                    : (row.state ?? "none"),
                generation: row.generation ?? 0,
              },
        authKind: row?.authKind ?? "none",
        agentConnection:
          agentConnection === null
            ? null
            : {
                state: agentConnection.state,
                generation: agentConnection.generation,
                authKind: agentConnection.authKind,
                ...callableOn(agentConnection),
              },
        personConnection:
          persons === null
            ? null
            : {
                userId: persons.userId,
                generation: persons.generation,
                authKind: persons.authKind,
                ...callableOn(persons),
              },
        ownAccountUnused,
        audience,
        ...callableTools(started, row, by),
        turnId,
        requesterSlackKind,
        attemptRequesters,
        actor: await actorOf(
          db,
          { ...session, agentId: release.agentId },
          input.sessionId,
          cause,
        ),
        routine: routine.routine_id === undefined ? null : routine,
        answersIn:
          answered.length === 0
            ? [cause?.kind === "api_key" ? "api" : "web"]
            : [
                ...new Set(
                  answered.map(({ surfaceKind }) => surfaceKind ?? "unknown"),
                ),
              ].sort(),
        recoveredBy: recovererOf(
          ran.own.find((turn) => turn.status === "running"),
        ),
      };
    },

    async recordRefusal(
      record:
        | WorkspaceMcpRefusalRecord
        | McpCallRefusalRecord
        | WorkspaceMcpServerRefusalRecord,
      cap?: McpRefusalCap,
    ) {
      const { result, sessionId, turnId } = record;
      let told: McpRefusal | null = null;
      let failed: unknown;
      if (refused !== undefined && turnId !== null) {
        try {
          told = await refused(db, { sessionId, turn: Number(turnId), result });
        } catch (error) {
          failed = error;
        }
      }
      // The receipt stands whether or not the person could be told.
      const id = await recordMcpRefusal(
        db,
        told === null ? record : { ...record, result: { ...result, told } },
        cap,
      );
      if (failed !== undefined) throw failed;
      return id;
    },

    noteTools: ({ connection, part, tools }) =>
      noteSeenTools(db, connection, part, tools),

    async recordCall(
      record: WorkspaceMcpCallRecord,
    ): Promise<WorkspaceMcpCallOutcome> {
      return await db.transaction(async (tx) => {
        // The session and attempt rows first, in a fence's order: an epoch
        // bump waits for the receipt, and a call after it records nothing.
        const rejected = await holdAttemptFence(tx, {
          sessionId: record.sessionId,
          attemptId: record.result.attempt_id,
        });
        if (rejected) return "fenced";
        // Held until the receipt is in: a reconnect waits, so the
        // generation named is the one whose credential was read.
        const [connection] = await tx
          .select({ generation: workspaceMcpConnections.generation })
          .from(workspaceMcpConnections)
          .where(
            and(
              eq(
                workspaceMcpConnections.serverId,
                record.result.workspace_server_id,
              ),
              eq(workspaceMcpConnections.subject, usedSubjectOf(record.result)),
              eq(workspaceMcpConnections.state, "active"),
              eq(
                workspaceMcpConnections.generation,
                record.result.connection_generation,
              ),
            ),
          )
          .for("share");
        if (connection === undefined) return "reconnected";
        if (
          record.write !== undefined &&
          !(await spendAssistantWrite(tx, {
            ...record.write,
            sessionId: record.sessionId,
            attemptId: record.result.attempt_id,
          }))
        ) {
          return "not_allowed";
        }
        await insertReceipt(
          tx,
          unlinkedReceipt({
            id: record.id,
            ownerId: record.ownerId,
            // Recorded by the egress proxy, which no request id reaches.
            requestId: null,
            operation: "call_mcp",
            targetRef: {
              session_id: record.sessionId,
              turn_id: record.turnId,
              request_id: null,
            },
            status: "accepted",
            result: record.result,
            actor: record.actor,
          }),
        );
        return "recorded";
      });
    },
  };
}
