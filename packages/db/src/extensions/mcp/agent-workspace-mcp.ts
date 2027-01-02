import {
  type AgentAccountOff,
  type AgentId,
  type OwnAccountSignIn,
  stricterPermission,
  type UserId,
  type WorkspaceMcpStart,
  workspaceMcpStartSchema,
} from "@werft-ai/contracts";
import {
  type AgentAccountSaid,
  type AgentMcpToolRules,
  type AgentWorkspaceMcpServerRow,
  type AgentWorkspaceMcpStore,
  agentAccountSaid,
  agentToolPermission,
  changedList,
  chosenMcpConnection,
  judgedWorkspaceMcpTools,
  type McpSituation,
  mcpConnectionServes,
  mcpToolsOffFor,
  NO_AGENT_TOOL_RULES,
  orderSessionExtensions,
  WORKSPACE_MCP_WORKSPACE_REF as SUBJECT,
  toolPermissionsRefusal,
  workspaceAccountServes,
  workspaceMcpSubjectRef,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { lockAgentToChange, releaseMcpOf } from "../../agents/index.ts";
import type { Database } from "../../queries.ts";
import {
  agentMcpServerSettings,
  agentReleases,
  agents,
  users,
  workspaceMcpConnections,
  workspaceMcpServers,
} from "../../schema.ts";
import { lastWorkspaceMcpCalls } from "../../sessions/index.ts";
import { notDeleted } from "../../soft-delete.ts";
import { rowsOf } from "../../statement-rows.ts";
import { writeSucceededReceipt } from "../../succeeded-receipt.ts";
import { takesOwnAccount } from "./account-asks.ts";
import {
  agentOnlyToolsOf,
  agentToolRulesOf,
  listedTo,
  toolRulesOf,
  workspacePermissionOf,
} from "./tool-rules.ts";
import { checkedServer, takesSignIns } from "./workspace-mcp-records.ts";

/** Whether an agent manager turned the workspace server off for the agent. */
export async function workspaceMcpTurnedOff(
  db: Database,
  of: { agentId: string; serverId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ state: agentMcpServerSettings.state })
    .from(agentMcpServerSettings)
    .where(
      and(
        eq(agentMcpServerSettings.agentId, of.agentId),
        eq(agentMcpServerSettings.serverId, of.serverId),
      ),
    )
    .limit(1);
  return row?.state === "off";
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
  /** What was chosen of it for the agent, if anything. */
  agentState: "on" | "off" | null;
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
  agentState: agentMcpServerSettings.state,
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
  assistant = false,
  releaseId?: string,
): Promise<ReturnType<typeof orderSessionExtensions>> {
  const agentRules = await agentToolRulesOf(
    db,
    of.agentId,
    rows.map((row) => row.id),
    releaseId,
  );
  const candidates = rows.map((row) => {
    const tools = row.tools.map((tool) => `mcp__${row.name}__${tool.name}`);
    const { blocked, asks } = judgedWorkspaceMcpTools(
      row.name,
      tools,
      toolRulesOf(row),
      { ...(agentRules.get(row.id) ?? NO_AGENT_TOOL_RULES), assistant },
    );
    return {
      entry: {
        id: row.id,
        name: row.name,
        url: row.url,
        tools: tools.filter((tool) => !blocked.has(tool)),
        ...(asks.length === 0 ? {} : { asks }),
      },
      agentLevel: row.agentState === "on",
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
  situationOf(agent: OfAgent): Promise<McpSituation>;
  /** Of these servers, those a call in it may use that person's account on. */
  ownAccountOn(
    agent: OfAgent,
    servers: readonly { id: string; name: string }[],
  ): Promise<readonly string[]>;
};

type ServerOn = Awaited<ReturnType<typeof serversOnFor>>[number];

/** The assistant never uses the company's account, only its person's own. */
const ownOnly = ({
  agentKind,
  authKind,
}: Pick<ServerOn, "agentKind" | "authKind">) =>
  !workspaceAccountServes({ assistant: agentKind === "assistant", authKind });

/**
 * The servers (`rows`) as the account a call to each would use now is listed
 * them (`chosenMcpConnection`), without those no account is there for. Of these,
 * `signInAgain` are the ones the holder's own would be used on, were it signed
 * in to again, and `agentAccountOff` the ones only the agent's is connected to,
 * `said` being what the agent is told of those.
 */
async function listedToAccounts(
  db: Database,
  agent: OfAgent,
  rows: readonly ServerOn[],
  turn: SessionMcpTurn,
): Promise<{
  listed: RideRow[];
  signInAgain: OwnAccountSignIn[];
  agentAccountOff: Omit<AgentAccountOff, "todo">[];
  todo: AgentAccountOff["todo"] | undefined;
  said: AgentAccountSaid;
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
  const situation: McpSituation = held.some((row) => row.subject !== SUBJECT)
    ? await turn.situationOf(agent)
    : {
        place: null,
        askedBy: null,
        askedFromOutside: "unknown",
        guests: "unknown",
      };
  const own = held.filter((row) => row.subject === ownSubject);
  const ownOn =
    own.length > 0 && mcpConnectionServes("user", situation)
      ? await turn.ownAccountOn(
          agent,
          rows.filter((row) => own.some(({ serverId }) => serverId === row.id)),
        )
      : [];
  const signInAgain: OwnAccountSignIn[] = [];
  const agentAccountOff: Omit<AgentAccountOff, "todo">[] = [];
  const listed = rows.flatMap((row) => {
    const connectionOf = (subject: string) =>
      held.find((one) => one.serverId === row.id && one.subject === subject);
    const agents = connectionOf(agentSubject);
    const theirs = ownOn.includes(row.id)
      ? own.find(({ serverId }) => serverId === row.id)
      : undefined;
    // One to be signed in to again is as none, as for a call.
    const persons = theirs?.state === "active" ? theirs : undefined;
    const owner = chosenMcpConnection(situation, {
      user: persons !== undefined,
      agent: agents !== undefined,
      workspace: connectionOf(SUBJECT) !== undefined && !ownOnly(row),
    });
    if (owner === null) {
      const { id, name } = row;
      if (theirs !== undefined) {
        signInAgain.push({ id, name, generation: theirs.generation });
      } else if (agents !== undefined) {
        agentAccountOff.push({ id, name, generation: agents.generation });
      }
      return [];
    }
    const used = { user: persons, agent: agents, workspace: undefined }[owner];
    return [used === undefined ? row : listedTo(row, used)];
  });
  return {
    listed,
    signInAgain,
    agentAccountOff,
    todo: situation.place?.todo,
    said: agentAccountSaid(situation),
  };
}

/** The checked servers on for the release's agent, by name. */
async function serversOnFor(tx: Database, releaseId: string, lock: boolean) {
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
      agentMcpServerSettings,
      and(
        eq(agentMcpServerSettings.agentId, agents.id),
        eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
      ),
    )
    .where(
      and(
        eq(agentReleases.id, releaseId),
        notDeleted(workspaceMcpServers),
        checkedServer,
        sql`${agentMcpServerSettings.state} IS DISTINCT FROM 'off'`,
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  return lock ? read.for("share", { of: workspaceMcpServers }) : read;
}

/** The addresses of the servers on for the release's agent, account or none. */
export const serverUrlsOn = async (
  db: Database,
  releaseId: string,
): Promise<string[]> =>
  (await serversOnFor(db, releaseId, false)).map(({ url }) => url);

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
  turn: SessionMcpTurn,
): Promise<ReadonlyMap<string, readonly ("own" | "agent" | "workspace")[]>> {
  const rows = await serversOnFor(db, releaseId, false);
  const [some] = rows;
  if (some === undefined) return new Map();
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const heard = await turn.situationOf(agent);
  const situation: McpSituation = {
    ...heard,
    guests: heard.guests === "unknown" ? "absent" : heard.guests,
  };
  const shared = (["agent", "workspace"] as const).filter((account) =>
    mcpConnectionServes(account, situation),
  );
  const own = mcpConnectionServes("user", situation)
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
 * would be used in that turn, were it signed in to again; `agentAccount`: the
 * agent's is there, and this is said of its not being used; `prepared`: an
 * account of it can be connected, which is so for nobody until an owner has
 * finished setting the server up.
 */
export async function serversWithoutAccount(
  db: Database,
  releaseId: string,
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
    agentAccount: AgentAccountSaid;
  }[]
> {
  const rows = await serversOnFor(db, releaseId, false);
  const [some] = rows;
  if (some === undefined) return [];
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const { listed, signInAgain, agentAccountOff, said } = await listedToAccounts(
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
      agentAccount: agentAccountOff.some(({ id }) => id === row.id)
        ? said
        : null,
    }));
}

/**
 * The servers a turn of the session may have gone without for want of an
 * account: what it has started of them is not among them, nor one left out
 * whole for its tools. One that was there at any time since the session began
 * is, as what was kept from a reader stays kept: turned off or deleted since,
 * or no longer taking an account of a person's own (`takesOwn`). `began` is
 * the time as the database wrote it.
 */
export async function serversNotStarted(
  db: Database,
  session: { releaseId: string; start: unknown; began: string },
): Promise<{ name: string; takesOwn: boolean }[]> {
  const began = sql`${session.began}::timestamptz`;
  const rows = await db
    .select({
      name: workspaceMcpServers.name,
      acceptedAuthKinds: workspaceMcpServers.acceptedAuthKinds,
      authKind: workspaceMcpServers.authKind,
      connectionLayers: workspaceMcpServers.connectionLayers,
      // Read only where no person's own is taken now.
      layersWere: sql<string[][] | null>`
        CASE WHEN NOT 'user' = ANY (${workspaceMcpServers.connectionLayers}) THEN (
          SELECT jsonb_agg(r.result -> 'before') FROM receipts r
          WHERE r.owner_id = ${workspaceMcpServers.workspaceId}::text
            AND r.created_at >= ${began}
            AND r.operation = 'set_workspace_mcp_connection_layers'
            AND r.result ->> 'server_id' = ${workspaceMcpServers.id}::text)
        END`,
      id: workspaceMcpServers.id,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .innerJoin(
      workspaceMcpServers,
      eq(workspaceMcpServers.workspaceId, agents.workspaceId),
    )
    .leftJoin(
      agentMcpServerSettings,
      and(
        eq(agentMcpServerSettings.agentId, agents.id),
        eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
      ),
    )
    .where(
      and(
        eq(agentReleases.id, session.releaseId),
        sql`(${workspaceMcpServers.deletedAt} < ${began}) IS NOT TRUE`,
        sql`(${agentMcpServerSettings.state} = 'off' AND ${agentMcpServerSettings.stateAt} < ${began}) IS NOT TRUE`,
      ),
    )
    .orderBy(asc(workspaceMcpServers.name));
  const taken = workspaceMcpStartSchema.safeParse(session.start).data;
  const has = new Set(
    [...(taken?.servers ?? []), ...(taken?.left_out ?? [])].map(({ id }) => id),
  );
  return rows
    .filter(({ id }) => !has.has(id))
    .map(({ name, layersWere, ...row }) => ({
      name,
      takesOwn: [row.connectionLayers, ...(layersWere ?? [])].some((layers) =>
        takesOwnAccount({
          ...row,
          connectionLayers: layers as typeof row.connectionLayers,
        }),
      ),
    }));
}

/**
 * The workspace servers the release's agent uses, with their URLs and tools
 * now, for `sessions.workspace_mcp_start`: every server of its workspace but
 * those turned off for it. Called with the agent row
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
  lock = true,
  nextTurn?: SessionMcpTurn,
): Promise<WorkspaceMcpStart | null> {
  const kept = await serversOnFor(tx, releaseId, lock);
  const [some] = kept;
  if (some === undefined) return null;
  const agent = { workspaceId: some.workspaceId, agentId: some.agentId };
  const { listed, signInAgain, ...off } =
    nextTurn === undefined
      ? {
          listed: kept.filter((row) => !ownOnly(row)),
          signInAgain: [],
          agentAccountOff: [],
          todo: undefined,
        }
      : await listedToAccounts(tx, agent, kept, nextTurn);
  const { todo } = off;
  const agentAccountOff =
    todo === undefined
      ? []
      : off.agentAccountOff.map((one) => ({ ...one, todo }));
  if (listed.length + signInAgain.length + agentAccountOff.length === 0) {
    return null;
  }
  const ride = await sessionRideOf(
    tx,
    agent,
    listed,
    some.agentKind === "assistant",
    releaseId,
  );
  const release = await releaseMcpOf(tx, releaseId);
  return {
    servers: ride.carried,
    ...(release?.deny.length ? { release_denies_moved: true } : {}),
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

/**
 * What each tool of a server has for the agent: by the workspace's rules
 * alone, and with its own. `own` is what its own connection is listed.
 */
function permissionsFor(
  server: Parameters<typeof workspacePermissionOf>[0],
  own:
    | NonNullable<
        ReturnType<Awaited<ReturnType<typeof agentOnlyToolsOf>>["get"]>
      >
    | undefined,
  rules: AgentMcpToolRules,
) {
  const toolsOff = mcpToolsOffFor(server.toolsOff, own ?? null);
  const workspace = workspacePermissionOf(
    { ...server, toolsOff },
    own?.tools ?? [],
  );
  return {
    toolsOff,
    workspace,
    effective: (tool: string) =>
      stricterPermission(workspace(tool), agentToolPermission(rules, tool)),
  };
}

async function listOf(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentWorkspaceMcpServerRow[]> {
  const rows = await db
    .select({
      ...rideColumns,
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
      agentMcpServerSettings,
      and(
        eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
        eq(agentMcpServerSettings.agentId, agentId),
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
  const agentRules = await agentToolRulesOf(
    db,
    agentId,
    rows.map((row) => row.id),
  );
  const agentTools = await agentOnlyToolsOf(db, rows, agentSubjectOf(agentId));
  // What a session started now would leave out, as its tab tells it.
  const ride = await sessionRideOf(
    db,
    { workspaceId, agentId },
    rows.filter(
      (row) => row.agentState !== "off" && row.network !== "unchecked",
    ),
  );
  const leftOut = new Map(
    ride.leftOut.map((server) => [server.id, server.reason]),
  );
  const judged = rows.map((row) => {
    const own = agentTools.get(row.id);
    return {
      ...row,
      ...permissionsFor(
        row,
        own,
        agentRules.get(row.id) ?? NO_AGENT_TOOL_RULES,
      ),
    };
  });
  return judged.map(({ workspace, effective, ...row }) => ({
    ...(leftOut.has(row.id) ? { sessionLeftOut: leftOut.get(row.id) } : {}),
    serverId: row.id,
    name: row.name,
    on: row.agentState !== "off",
    unchecked: row.network === "unchecked",
    unprepared: !takesSignIns(row),
    state: row.state ?? "none",
    ...(agentTools.get(row.id)?.inUse ? { agentAccount: true as const } : {}),
    connectedBy:
      row.connectedByUserId === null ||
      row.connectedByUserId === undefined ||
      row.connectorName === null
        ? null
        : { userId: row.connectedByUserId, displayName: row.connectorName },
    toolCount: row.tools.length,
    tools: [
      ...row.tools.map(({ name, description }) => ({
        name,
        description,
        readOnly: toolRulesOf(row).readOnly.includes(name),
        agentAccountOnly: false,
      })),
      ...(agentTools.get(row.id)?.tools ?? []).map(
        ({ name, description, readOnly }) => ({
          name,
          description,
          readOnly,
          agentAccountOnly: true,
        }),
      ),
    ].map((tool) => ({
      ...tool,
      permission: effective(tool.name),
      workspacePermission: workspace(tool.name),
      blockedForAgent:
        agentToolPermission(
          agentRules.get(row.id) ?? NO_AGENT_TOOL_RULES,
          tool.name,
        ) === "block",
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
        // All of them, as a list stored meanwhile writes the agent's row too.
        const held = await tx
          .select({ id: workspaceMcpServers.id })
          .from(workspaceMcpServers)
          .where(
            and(
              eq(workspaceMcpServers.workspaceId, ws),
              notDeleted(workspaceMcpServers),
            ),
          )
          .orderBy(asc(workspaceMcpServers.id))
          .for("share");
        const known = new Set(
          held.map((row) => row.id).filter((id) => namedOn.includes(id)),
        );
        const unknown = namedOn.findIndex((id) => !known.has(id));
        if (unknown >= 0) {
          return { outcome: "server_unknown" as const, at: unknown };
        }
        const servers = await tx
          .select({
            id: workspaceMcpServers.id,
            name: workspaceMcpServers.name,
            state: agentMcpServerSettings.state,
          })
          .from(workspaceMcpServers)
          .leftJoin(
            agentMcpServerSettings,
            and(
              eq(agentMcpServerSettings.serverId, workspaceMcpServers.id),
              eq(agentMcpServerSettings.agentId, agentId),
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
          .filter((row) => row.state !== "off")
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
        const same =
          before.length === after.length &&
          before.every((row) => keptIds.has(row.id));
        if (same) return { outcome: "saved" as const, receiptId: null };
        // Every server's state is said by a save; one it leaves as it was
        // keeps who set it and when.
        await tx
          .insert(agentMcpServerSettings)
          .values(
            servers.map((row) => ({
              agentId,
              workspaceId: ws,
              serverId: row.id,
              state: keptIds.has(row.id) ? ("on" as const) : ("off" as const),
              stateByUserId: input.userId,
              stateAt: sql`now()`,
            })),
          )
          .onConflictDoUpdate({
            target: [
              agentMcpServerSettings.agentId,
              agentMcpServerSettings.serverId,
            ],
            set: {
              state: sql`excluded.state`,
              stateByUserId: input.userId,
              stateAt: sql`now()`,
            },
            setWhere: sql`${agentMcpServerSettings.state} IS DISTINCT FROM excluded.state`,
          });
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
          .select()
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
        const own = (
          await agentOnlyToolsOf(tx, [server], agentSubjectOf(agentId))
        ).get(server.id);
        // The agent row's lock keeps its rules from moving under this.
        const rules = (await agentToolRulesOf(tx, agentId, [server.id])).get(
          server.id,
        );
        const held = rules ?? NO_AGENT_TOOL_RULES;
        const { workspace, effective } = permissionsFor(server, own, held);
        const { permissions } = input;
        const listed = new Set(
          [...server.tools, ...(own?.tools ?? [])].map((tool) => tool.name),
        );
        const refusal = toolPermissionsRefusal(input, listed, effective);
        if (refusal !== null) return refusal;
        const names = Object.keys(permissions).sort();
        const wanted = (name: string) => permissions[name] ?? "block";
        const loose = names.find(
          (name) =>
            stricterPermission(workspace(name), wanted(name)) !== wanted(name),
        );
        if (loose !== undefined) {
          return { outcome: "too_loose" as const, tool: loose };
        }
        if (
          names.every(
            (name) => agentToolPermission(held, name) === wanted(name),
          )
        ) {
          return { outcome: "saved" as const, receiptId: null };
        }
        const kept = (
          stored: readonly string[],
          has: (name: string) => boolean,
        ) =>
          [
            ...stored.filter((name) => !names.includes(name)),
            ...names.filter(has),
          ].sort();
        const { only } = held;
        // By name too where all but `only` is blocked: an earlier release
        // reads no other column. Of every account's list, people's own too,
        // which is stored and never told.
        const [every] =
          only === undefined
            ? []
            : rowsOf<{ names: string[] }>(
                await tx.execute(
                  sql`SELECT workspace_mcp_listed_names(${server.id}::uuid) AS names`,
                ),
              );
        const saved = {
          blockedTools: kept(
            only === undefined
              ? held.blocked
              : [
                  ...new Set([
                    ...held.blocked,
                    ...(every?.names ?? []).filter(
                      (name) => !only.includes(name),
                    ),
                  ]),
                ],
            (name) => wanted(name) !== "allow",
          ),
          askTools: kept(held.asks, (name) => wanted(name) === "ask"),
          onlyTools:
            only === undefined
              ? null
              : kept(only, (name) => wanted(name) !== "block"),
          // From here on the row is all that says it.
          ...(rules?.releaseDeniesHeld && {
            releaseDeniesHeld: rules.releaseDeniesHeld,
          }),
          blockedByUserId: input.userId,
          blockedAt: sql`now()`,
        };
        await tx
          .insert(agentMcpServerSettings)
          .values({
            agentId,
            workspaceId: ws,
            serverId: server.id,
            ...saved,
          })
          .onConflictDoUpdate({
            target: [
              agentMcpServerSettings.agentId,
              agentMcpServerSettings.serverId,
            ],
            set: saved,
          });
        const receiptId = await writeSucceededReceipt(tx, input.principal, {
          operation: "set_agent_workspace_mcp_tools",
          resource: { kind: "agent", id: agentId },
          workspaceId: ws,
          result: {
            agent_id: agentId,
            server_id: server.id,
            name: server.name,
            before: Object.fromEntries(
              names.map((name) => [name, effective(name)]),
            ),
            after: Object.fromEntries(
              names.map((name) => [name, wanted(name)]),
            ),
          },
        });
        return { outcome: "saved" as const, receiptId };
      });
    },
  };
}
