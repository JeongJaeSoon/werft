import type {
  AgentAccountOff,
  AgentId,
  OwnAccountSignIn,
  UserId,
  WorkspaceMcpStart,
} from "@werft-ai/contracts";
import {
  type AgentWorkspaceMcpServerRow,
  type AgentWorkspaceMcpStore,
  blockedWorkspaceMcpTools,
  changedList,
  chooseMcpAccount,
  type McpAccountPlace,
  mcpToolsOffFor,
  orderSessionExtensions,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  savedToolWords,
  workspaceMcpSubjectRef,
  workspaceMcpToolBlocker,
} from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";
import { lockAgentToChange } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentReleases,
  agents,
  agentWorkspaceMcpServers,
  agentWorkspaceMcpServersOff,
  agentWorkspaceMcpServerTools,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { lastWorkspaceMcpCalls } from "../../sessions/index.ts";
import { notDeleted } from "../../soft-delete.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { takesOwnAccount } from "./account-asks.ts";
import {
  agentBlockedToolsOf,
  agentOnlyToolsOf,
  listedTo,
  toolRulesOf,
} from "./tool-rules.ts";
import { checkedServer, takesSignIns } from "./workspace-mcp-records.ts";

/** Whether an agent manager turned the workspace server off for the agent. */
export async function workspaceMcpTurnedOff(
  db: Database,
  of: { agentId: string; serverId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ serverId: agentWorkspaceMcpServersOff.serverId })
    .from(agentWorkspaceMcpServersOff)
    .where(
      and(
        eq(agentWorkspaceMcpServersOff.agentId, of.agentId),
        eq(agentWorkspaceMcpServersOff.serverId, of.serverId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** A workspace server as the session ride order reads it. */
type RideRow = Pick<
  typeof workspaceMcpServers.$inferSelect,
  | "id"
  | "name"
  | "url"
  | "tools"
  | "toolDefault"
  | "toolChoices"
  | "toolsReadOnly"
  | "toolsHintsReadAt"
  | "toolsReadAt"
  | "toolsIncomplete"
  | "toolsOff"
  | "createdAt"
> & {
  /** The agent's `agent_workspace_mcp_servers` row for it, if any. */
  agentOn: string | null;
};

const rideColumns = {
  id: workspaceMcpServers.id,
  name: workspaceMcpServers.name,
  url: workspaceMcpServers.url,
  tools: workspaceMcpServers.tools,
  toolDefault: workspaceMcpServers.toolDefault,
  toolChoices: workspaceMcpServers.toolChoices,
  toolsReadOnly: workspaceMcpServers.toolsReadOnly,
  toolsHintsReadAt: workspaceMcpServers.toolsHintsReadAt,
  toolsReadAt: workspaceMcpServers.toolsReadAt,
  toolsIncomplete: workspaceMcpServers.toolsIncomplete,
  toolsOff: workspaceMcpServers.toolsOff,
  createdAt: workspaceMcpServers.createdAt,
  agentOn: agentWorkspaceMcpServers.serverId,
};

/**
 * Which of the agent's servers (`rows`, on for it) a session it starts now
 * carries and which it leaves out, whole, in the ride order
 * (`orderSessionExtensions`). A server's tools are those its rules let the
 * agent call. The agent's last calls are read only when servers do not all
 * fit, as that is all they order.
 */
async function sessionRideOf(
  db: Database,
  of: { workspaceId: string; agentId: string },
  rows: readonly RideRow[],
): Promise<ReturnType<typeof orderSessionExtensions>> {
  const agentBlocked = await agentBlockedToolsOf(
    db,
    of.agentId,
    rows.map((row) => row.id),
  );
  const candidates = rows.map((row) => {
    const tools = row.tools.map((tool) => `mcp__${row.name}__${tool.name}`);
    const blocked = blockedWorkspaceMcpTools(
      row.name,
      tools,
      toolRulesOf(row),
      agentBlocked.get(row.id) ?? [],
    );
    return {
      entry: {
        id: row.id,
        name: row.name,
        url: row.url,
        tools: tools.filter((tool) => !blocked.has(tool)),
      },
      agentLevel: row.agentOn !== null,
      lastCalledAt: null,
      createdAt: row.createdAt,
      toolsIncomplete: row.toolsIncomplete,
    };
  });
  const first = orderSessionExtensions(candidates);
  if (!first.leftOut.some((server) => server.reason === "session_full")) {
    return first;
  }
  const called = await lastWorkspaceMcpCalls(db, {
    ...of,
    serverIds: rows.map((row) => row.id),
  });
  return orderSessionExtensions(
    candidates.map((candidate) => ({
      ...candidate,
      lastCalledAt: called.get(candidate.entry.id) ?? null,
    })),
  );
}

const agentSubjectOf = (agentId: string) =>
  workspaceMcpSubjectRef({ kind: "agent", agentId: agentId as AgentId });

type OfAgent = { workspaceId: string; agentId: string };

/** The turn a session takes next, for whose account its calls may use. */
export type SessionMcpTurn = {
  /** Who holds the session: the one person whose own account it might use. */
  holderId: string | null;
  placeOf(agent: OfAgent): Promise<McpAccountPlace>;
  /** Of these servers, those a call in it may use that person's account on. */
  ownAccountOn(
    agent: OfAgent,
    servers: readonly { id: string; name: string }[],
  ): Promise<readonly string[]>;
};

type ServerOn = Awaited<ReturnType<typeof serversOnFor>>[number];

/** The assistant never uses the company's account, only its person's own. */
const ownOnly = (row: Pick<ServerOn, "agentKind" | "authKind">) =>
  row.agentKind === "assistant" && row.authKind !== "none";

/**
 * The servers (`rows`) as the account a call to each would use now is listed
 * them (`chooseMcpAccount`), without those no account is there for. Of these,
 * `signInAgain` are the ones the holder's own would be used on, were it signed
 * in to again, and `agentAccountOff` the ones only the agent's is connected to.
 */
async function listedToAccounts(
  db: Database,
  agent: OfAgent,
  rows: readonly ServerOn[],
  turn: SessionMcpTurn,
): Promise<{
  listed: RideRow[];
  signInAgain: OwnAccountSignIn[];
  agentAccountOff: AgentAccountOff[];
}> {
  const agentSubject = agentSubjectOf(agent.agentId);
  const holderId = turn.holderId as UserId | null;
  const ownSubject =
    holderId === null
      ? null
      : workspaceMcpSubjectRef({ kind: "user", userId: holderId });
  const held = await db
    .select({
      serverId: workspaceMcpConnections.serverId,
      subject: workspaceMcpConnections.subject,
      state: workspaceMcpConnections.state,
      generation: workspaceMcpConnections.generation,
      toolList: workspaceMcpConnections.toolList,
    })
    .from(workspaceMcpConnections)
    .where(
      and(
        inArray(
          workspaceMcpConnections.serverId,
          rows.map((row) => row.id),
        ),
        inArray(workspaceMcpConnections.subject, [
          SUBJECT,
          agentSubject,
          ...(ownSubject === null ? [] : [ownSubject]),
        ]),
        ne(workspaceMcpConnections.state, "none"),
      ),
    );
  const place: McpAccountPlace = held.some((row) => row.subject !== SUBJECT)
    ? await turn.placeOf(agent)
    : { kind: "wide_web" };
  const own = held.filter((row) => row.subject === ownSubject);
  const ownOn =
    place.kind === "personal" && own.length > 0
      ? await turn.ownAccountOn(
          agent,
          rows.filter((row) => own.some(({ serverId }) => serverId === row.id)),
        )
      : [];
  const signInAgain: OwnAccountSignIn[] = [];
  const agentAccountOff: AgentAccountOff[] = [];
  const listed = rows.flatMap((row) => {
    const connectionOf = (subject: string) =>
      held.find((one) => one.serverId === row.id && one.subject === subject);
    const agents = connectionOf(agentSubject);
    const theirs = ownOn.includes(row.id)
      ? own.find(({ serverId }) => serverId === row.id)
      : undefined;
    // One to be signed in to again is as none, as for a call.
    const persons = theirs?.state === "active" ? theirs : undefined;
    const choice = chooseMcpAccount({
      place,
      personalChosen: false,
      connections: {
        user: persons === undefined ? null : holderId,
        agent: agents === undefined ? null : (agent.agentId as AgentId),
        workspace: connectionOf(SUBJECT) !== undefined && !ownOnly(row),
      },
    });
    if (choice.outcome === "refused") {
      const { id, name } = row;
      if (theirs !== undefined) {
        signInAgain.push({ id, name, generation: theirs.generation });
      } else if (agents !== undefined && "todo" in place && place.todo) {
        const { generation } = agents;
        agentAccountOff.push({ id, name, generation, todo: place.todo });
      }
      return [];
    }
    const used = { user: persons, agent: agents, workspace: undefined }[
      choice.account.kind
    ];
    return [used === undefined ? row : listedTo(row, used)];
  });
  return { listed, signInAgain, agentAccountOff };
}

/**
 * The checked servers on for the release's agent, by name, and of those only
 * the ones the caller's limit names (`allowed`).
 */
async function serversOnFor(
  tx: Database,
  releaseId: string,
  allowed: readonly string[] | null,
  lock: boolean,
) {
  const read = tx
    .select({
      ...rideColumns,
      agentId: agents.id,
      agentKind: agents.kind,
      workspaceId: agents.workspaceId,
      acceptedAuthKinds: workspaceMcpServers.acceptedAuthKinds,
      authKind: workspaceMcpServers.authKind,
      connectionLayers: workspaceMcpServers.connectionLayers,
      oauth: workspaceMcpServers.oauth,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.workspaceId, agents.workspaceId),
    )
    .leftJoin(
      agentWorkspaceMcpServersOff,
      and(
        eq(agentWorkspaceMcpServersOff.agentId, agents.id),
        eq(agentWorkspaceMcpServersOff.serverId, workspaceMcpServers.id),
      ),
    )
    .leftJoin(
      agentWorkspaceMcpServers,
      and(
        eq(agentWorkspaceMcpServers.agentId, agents.id),
        eq(agentWorkspaceMcpServers.serverId, workspaceMcpServers.id),
      ),
    )
    .where(
      and(
        eq(agentReleases.id, releaseId),
        notDeleted(workspaceMcpServers),
        checkedServer,
        isNull(agentWorkspaceMcpServersOff.serverId),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  const rows = lock
    ? await read.for("share", { of: workspaceMcpServers })
    : await read;
  return allowed === null
    ? rows
    : rows.filter((row) => allowed.includes(row.name));
}

/** The addresses of the servers on for the release's agent, account or none. */
export const serverUrlsOn = async (
  db: Database,
  releaseId: string,
  allowed: readonly string[] | null,
): Promise<string[]> =>
  (await serversOnFor(db, releaseId, allowed, false)).map(({ url }) => url);

/**
 * Whose accounts of a server `turn` would use, were they connected now, in
 * the order it would: by the server's id, none for one that is not on for the
 * agent. The place and the person are judged as for a call (`listedToAccounts`),
 * but guests nobody has heard of lately do not rule the agent's out: Slack is
 * asked of them before a call.
 */
export async function accountsUsedIn(
  db: Database,
  releaseId: string,
  allowed: readonly string[] | null,
  turn: SessionMcpTurn,
): Promise<ReadonlyMap<string, readonly ("own" | "agent" | "workspace")[]>> {
  const rows = await serversOnFor(db, releaseId, allowed, false);
  const [some] = rows;
  if (some === undefined) return new Map();
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const heard = await turn.placeOf(agent);
  const place: McpAccountPlace =
    "guests" in heard && heard.guests === "unknown"
      ? { ...heard, guests: "absent" }
      : heard;
  const uses = (account: "agent" | "workspace") =>
    chooseMcpAccount({
      place,
      personalChosen: false,
      connections: {
        user: null,
        agent: account === "agent" ? (agent.agentId as AgentId) : null,
        workspace: account === "workspace",
      },
    }).outcome === "use";
  const shared = (["agent", "workspace"] as const).filter(uses);
  const own =
    place.kind === "personal"
      ? await turn.ownAccountOn(agent, rows.filter(takesOwnAccount))
      : [];
  return new Map(
    rows.map((row) => [
      row.id,
      [
        ...(own.includes(row.id) ? (["own"] as const) : []),
        ...shared.filter(
          (account) =>
            !ownOnly(row) && (row.connectionLayers?.includes(account) ?? true),
        ),
      ],
    ]),
  );
}

/**
 * The servers on for the release's agent that `nextTurn` has no account for.
 * `takesOwn`: it takes one of a person's own; `signInAgain`: the holder's own
 * would be used in that turn, were it signed in to again; `agentAccountOff`:
 * the agent's is there, and only another session would use it; `prepared`:
 * an account of it can be connected, which is so for nobody until an owner
 * has finished setting the server up.
 */
export async function serversWithoutAccount(
  db: Database,
  releaseId: string,
  allowed: readonly string[] | null,
  nextTurn: SessionMcpTurn,
): Promise<
  {
    id: string;
    name: string;
    url: string;
    ofAssistant: boolean;
    prepared: boolean;
    takesOwn: boolean;
    signInAgain: boolean;
    agentAccountOff: boolean;
  }[]
> {
  const rows = await serversOnFor(db, releaseId, allowed, false);
  const [some] = rows;
  if (some === undefined) return [];
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const { listed, signInAgain, agentAccountOff } = await listedToAccounts(
    db,
    agent,
    rows,
    nextTurn,
  );
  const usable = new Set(listed.map(({ id }) => id));
  return rows
    .filter((row) => !usable.has(row.id))
    .map((row) => ({
      id: row.id,
      name: row.name,
      url: row.url,
      ofAssistant: row.agentKind === "assistant",
      prepared: takesSignIns(row),
      takesOwn: takesOwnAccount(row),
      signInAgain: signInAgain.some(({ id }) => id === row.id),
      agentAccountOff: agentAccountOff.some(({ id }) => id === row.id),
    }));
}

/**
 * The workspace servers the release's agent uses, with their URLs and tools
 * now, for `sessions.workspace_mcp_start`: every server of its workspace but
 * those turned off for it, and, when the caller's limit names the MCP
 * servers it may reach (`allowed`), only those. Called with the agent row
 * held FOR SHARE (a save holds it FOR UPDATE), so the agent's choices cannot
 * move; the server rows are held FOR SHARE so a delete, or a change of their
 * tool rules, waits for the session row. Servers ride whole, in their order,
 * as far as a session carries; `left_out` names the rest. Null when the
 * agent uses none. Without `lock`, as a turn boundary reads it after the
 * session row: a change landing after the read reaches the next boundary.
 *
 * With `nextTurn`, asked only when the agent or the session's holder has a
 * connection of their own, each server comes with the tools it lists to the
 * account a call there would use, and one with no account to use is left out,
 * in `sign_in_again` when the holder's own would be back by signing in, and
 * in `agent_account_off` when the agent's would do in another session.
 * Without it, with the tools the workspace's account is listed: a session
 * about to be made has no turn yet to choose by.
 */
export async function captureWorkspaceMcpStart(
  tx: Database,
  releaseId: string,
  allowed: readonly string[] | null = null,
  lock = true,
  nextTurn?: SessionMcpTurn,
): Promise<WorkspaceMcpStart | null> {
  const kept = await serversOnFor(tx, releaseId, allowed, lock);
  const [some] = kept;
  if (some === undefined) return null;
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const { listed, signInAgain, agentAccountOff } =
    nextTurn === undefined
      ? {
          listed: kept.filter((row) => !ownOnly(row)),
          signInAgain: [],
          agentAccountOff: [],
        }
      : await listedToAccounts(tx, agent, kept, nextTurn);
  if (listed.length + signInAgain.length + agentAccountOff.length === 0) {
    return null;
  }
  const ride = await sessionRideOf(tx, agent, listed);
  return {
    servers: ride.carried,
    ...(ride.leftOut.length === 0 ? {} : { left_out: ride.leftOut }),
    ...(signInAgain.length === 0 ? {} : { sign_in_again: signInAgain }),
    ...(agentAccountOff.length === 0
      ? {}
      : { agent_account_off: agentAccountOff }),
  };
}

/**
 * Whether the account a call of the agent's uses is listed the tool: its own
 * once it has one, connected or to be signed in to again, else the workspace's.
 */
function availableTo(
  server: { state: string | null },
  own: { now: ReadonlySet<string>; inUse: boolean } | undefined,
  tool: { name: string; agentAccountOnly: boolean },
): boolean {
  if (own?.inUse) return own.now.has(tool.name);
  return server.state === "active" && !tool.agentAccountOnly;
}

async function listOf(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentWorkspaceMcpServerRow[]> {
  const rows = await db
    .select({
      ...rideColumns,
      off: agentWorkspaceMcpServersOff.serverId,
      network: workspaceMcpServers.network,
      authKind: workspaceMcpServers.authKind,
      acceptedAuthKinds: workspaceMcpServers.acceptedAuthKinds,
      oauth: workspaceMcpServers.oauth,
      state: workspaceMcpConnections.state,
      connectedByUserId: workspaceMcpConnections.connectedByUserId,
      connectorName: users.displayName,
    })
    .from(workspaceMcpServers)
    .leftJoin(
      agentWorkspaceMcpServersOff,
      and(
        eq(agentWorkspaceMcpServersOff.serverId, workspaceMcpServers.id),
        eq(agentWorkspaceMcpServersOff.agentId, agentId),
      ),
    )
    .leftJoin(
      agentWorkspaceMcpServers,
      and(
        eq(agentWorkspaceMcpServers.serverId, workspaceMcpServers.id),
        eq(agentWorkspaceMcpServers.agentId, agentId),
      ),
    )
    .leftJoin(
      workspaceMcpConnections,
      and(
        eq(workspaceMcpConnections.serverId, workspaceMcpServers.id),
        eq(workspaceMcpConnections.subject, SUBJECT),
      ),
    )
    .leftJoin(users, eq(users.id, workspaceMcpConnections.connectedByUserId))
    .where(
      and(
        eq(workspaceMcpServers.workspaceId, workspaceId),
        notDeleted(workspaceMcpServers),
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  const agentBlocked = await agentBlockedToolsOf(
    db,
    agentId,
    rows.map((row) => row.id),
  );
  const agentTools = await agentOnlyToolsOf(db, rows, agentSubjectOf(agentId));
  // What a session started now would leave out, as its tab tells it; a
  // caller's limit, known only at a start, is not applied here.
  const ride = await sessionRideOf(
    db,
    { workspaceId, agentId },
    rows.filter((row) => row.off === null && row.network !== "unchecked"),
  );
  const leftOut = new Map(
    ride.leftOut.map((server) => [server.id, server.reason]),
  );
  const offForAgent = rows.map((row) => ({
    ...row,
    toolsOff: mcpToolsOffFor(row.toolsOff, agentTools.get(row.id) ?? null),
  }));
  return offForAgent.map((row) => ({
    ...(leftOut.has(row.id) ? { sessionLeftOut: leftOut.get(row.id) } : {}),
    serverId: row.id,
    name: row.name,
    on: row.off === null,
    unchecked: row.network === "unchecked",
    unprepared: !takesSignIns(row),
    state: row.state ?? "none",
    connectedBy:
      row.connectedByUserId === null ||
      row.connectedByUserId === undefined ||
      row.connectorName === null
        ? null
        : { userId: row.connectedByUserId, displayName: row.connectorName },
    toolCount: row.tools.length,
    toolDefault: row.toolDefault,
    tools: [
      ...row.tools.map(({ name }) => ({
        name,
        readOnly: toolRulesOf(row).readOnly.includes(name),
        agentAccountOnly: false,
      })),
      ...(agentTools.get(row.id)?.tools ?? []).map(({ name, readOnly }) => ({
        name,
        readOnly,
        agentAccountOnly: true,
      })),
    ].map((tool) => ({
      ...tool,
      workspaceAllowed:
        workspaceMcpToolBlocker(
          { ...toolRulesOf(row), readOnly: tool.readOnly ? [tool.name] : [] },
          tool.name,
          [],
        ) === null,
      agentBlocked: (agentBlocked.get(row.id) ?? []).includes(tool.name),
      available: availableTo(row, agentTools.get(row.id), tool),
      ...(Object.hasOwn(row.toolsOff, tool.name)
        ? { off: row.toolsOff[tool.name] }
        : {}),
    })),
  }));
}

export function createPostgresAgentWorkspaceMcpStore(
  db: Database,
): AgentWorkspaceMcpStore {
  return {
    async list(workspaceId, agentId) {
      const ws = workspaceId.toLowerCase();
      const id = agentId.toLowerCase();
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.workspaceId, ws), eq(agents.id, id)))
        .limit(1);
      if (agent === undefined) return null;
      return listOf(db, ws, id);
    },

    put(input) {
      return db.transaction(async (tx) => {
        const ws = input.workspaceId.toLowerCase();
        const agentId = input.agentId.toLowerCase();
        // Agent row first, then the servers: the order a session start takes.
        const locked = await lockAgentToChange(tx, input, agentId);
        if ("outcome" in locked) return locked;
        const { change } = input;
        const namedOn = "whole" in change ? change.whole : change.add;
        const named =
          namedOn.length === 0
            ? []
            : await tx
                .select({ id: workspaceMcpServers.id })
                .from(workspaceMcpServers)
                .where(
                  and(
                    eq(workspaceMcpServers.workspaceId, ws),
                    inArray(workspaceMcpServers.id, [...namedOn]),
                    notDeleted(workspaceMcpServers),
                  ),
                )
                .for("share");
        const known = new Set(named.map((row) => row.id));
        const unknown = namedOn.findIndex((id) => !known.has(id));
        if (unknown >= 0) {
          return { outcome: "server_unknown" as const, at: unknown };
        }
        const servers = await tx
          .select({
            id: workspaceMcpServers.id,
            name: workspaceMcpServers.name,
            off: agentWorkspaceMcpServersOff.serverId,
          })
          .from(workspaceMcpServers)
          .leftJoin(
            agentWorkspaceMcpServersOff,
            and(
              eq(agentWorkspaceMcpServersOff.serverId, workspaceMcpServers.id),
              eq(agentWorkspaceMcpServersOff.agentId, agentId),
            ),
          )
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              notDeleted(workspaceMcpServers),
            ),
          )
          .orderBy(asc(workspaceMcpServers.name));
        const before = servers
          .filter((row) => row.off === null)
          .map(({ id, name }) => ({ id, name }));
        // A whole list says nothing of a server its client had not read.
        const unread = (id: string) =>
          "whole" in change &&
          input.seenServerIds !== undefined &&
          !input.seenServerIds.includes(id) &&
          !known.has(id);
        const on = before.map((row) => row.id);
        const changed = changedList(
          on.filter((id) => !unread(id)),
          change,
        );
        if (changed === null) return { outcome: "list_changed" as const };
        const keptIds = new Set([...changed, ...on.filter(unread)]);
        const after = servers
          .filter((row) => keptIds.has(row.id))
          .map(({ id, name }) => ({ id, name }));
        // A row an earlier control-host reads as on must not name a server
        // left off: a pair left in both tables reads as on there.
        const rows = await tx
          .select({ serverId: agentWorkspaceMcpServers.serverId })
          .from(agentWorkspaceMcpServers)
          .where(eq(agentWorkspaceMcpServers.agentId, agentId));
        const same =
          before.length === after.length &&
          before.every((row) => keptIds.has(row.id)) &&
          rows.every((row) => keptIds.has(row.serverId));
        if (same) return { outcome: "saved" as const, receiptId: null };
        // Off pairs are kept apart from agentWorkspaceMcpServers, and its
        // rows name exactly the servers left on: a control-host from before
        // default-on reads a row there as on, so it too keeps the off ones off.
        const onIds = after.map((row) => row.id);
        const off = servers.filter((row) => !keptIds.has(row.id));
        if (onIds.length > 0) {
          await tx
            .delete(agentWorkspaceMcpServersOff)
            .where(
              and(
                eq(agentWorkspaceMcpServersOff.agentId, agentId),
                inArray(agentWorkspaceMcpServersOff.serverId, onIds),
              ),
            );
        }
        if (off.length > 0) {
          await tx
            .insert(agentWorkspaceMcpServersOff)
            .values(
              off.map((row) => ({
                agentId,
                workspaceId: ws,
                serverId: row.id,
                turnedOffByUserId: input.userId,
              })),
            )
            .onConflictDoNothing();
        }
        await tx
          .delete(agentWorkspaceMcpServers)
          .where(
            and(
              eq(agentWorkspaceMcpServers.agentId, agentId),
              onIds.length === 0
                ? undefined
                : notInArray(agentWorkspaceMcpServers.serverId, onIds),
            ),
          );
        if (onIds.length > 0) {
          await tx
            .insert(agentWorkspaceMcpServers)
            .values(
              onIds.map((serverId) => ({
                agentId,
                workspaceId: ws,
                serverId,
                addedByUserId: input.userId,
              })),
            )
            .onConflictDoNothing();
        }
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_workspace_mcp",
          resource: { kind: "agent", id: agentId },
          workspaceId: ws,
          result: { agent_id: agentId, before, after },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },

    putTools(input) {
      return db.transaction(async (tx) => {
        const ws = input.workspaceId.toLowerCase();
        const agentId = input.agentId.toLowerCase();
        // Agent row first, then the server: the order a session start takes.
        const locked = await lockAgentToChange(tx, input, agentId);
        if ("outcome" in locked) return locked;
        const [server] = await tx
          .select({
            id: workspaceMcpServers.id,
            name: workspaceMcpServers.name,
            tools: workspaceMcpServers.tools,
          })
          .from(workspaceMcpServers)
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              eq(workspaceMcpServers.id, input.serverId),
              notDeleted(workspaceMcpServers),
            ),
          )
          .for("share");
        if (server === undefined) {
          return { outcome: "server_unknown" as const };
        }
        const agentTools = await agentOnlyToolsOf(
          tx,
          [server],
          agentSubjectOf(agentId),
        );
        const listed = new Set(
          [...server.tools, ...(agentTools.get(server.id)?.tools ?? [])].map(
            (tool) => tool.name,
          ),
        );
        const [held] = await tx
          .select({ blocked: agentWorkspaceMcpServerTools.blocked })
          .from(agentWorkspaceMcpServerTools)
          .where(
            and(
              eq(agentWorkspaceMcpServerTools.agentId, agentId),
              eq(agentWorkspaceMcpServerTools.serverId, server.id),
            ),
          )
          .for("update");
        const before = [...(held?.blocked ?? [])].sort();
        const blocks = (names: readonly string[]) =>
          Object.fromEntries(names.map((name) => [name, "block"]));
        const { stale, words } = savedToolWords({
          listed,
          // Only blocks are kept here, and those stay either way.
          whole: false,
          stored: blocks(before),
          expected: blocks(input.expectedBlocked),
          next: blocks(input.blocked),
        });
        if (stale) return { outcome: "stale" as const };
        const unknown = input.blocked.find((name) => !listed.has(name));
        if (unknown !== undefined) {
          return { outcome: "tool_unknown" as const, tool: unknown };
        }
        const after = Object.keys(words).sort();
        if (JSON.stringify(before) === JSON.stringify(after)) {
          return { outcome: "saved" as const, receiptId: null };
        }
        if (after.length === 0) {
          await tx
            .delete(agentWorkspaceMcpServerTools)
            .where(
              and(
                eq(agentWorkspaceMcpServerTools.agentId, agentId),
                eq(agentWorkspaceMcpServerTools.serverId, server.id),
              ),
            );
        } else {
          await tx
            .insert(agentWorkspaceMcpServerTools)
            .values({
              agentId,
              workspaceId: ws,
              serverId: server.id,
              blocked: after,
              changedByUserId: input.userId,
            })
            .onConflictDoUpdate({
              target: [
                agentWorkspaceMcpServerTools.agentId,
                agentWorkspaceMcpServerTools.serverId,
              ],
              set: {
                blocked: after,
                changedByUserId: input.userId,
                changedAt: sql`now()`,
              },
            });
        }
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_workspace_mcp_tools",
          resource: { kind: "agent", id: agentId },
          workspaceId: ws,
          result: {
            agent_id: agentId,
            server_id: server.id,
            name: server.name,
            before,
            after,
          },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
