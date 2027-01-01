import { createHash } from "node:crypto";
import type {
  AgentOwnConnections,
  ManagingTeamKeep,
  ManagingTeamReview,
  ManagingTeamReviewPart,
  TeamMemberRole,
} from "@werft-ai/contracts";
import type {
  AgentTeamChangeRecord,
  ManagingTeamStore,
  PreviewManagingTeamResult,
  Principal,
  SetManagingTeamResult,
  TeamActor,
} from "@werft-ai/platform";
import { roleHolds } from "@werft-ai/platform";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { writeManagingTeam } from "../agents/index.ts";
import { transactionWithBindingRetry, UUID } from "../control-shared.ts";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agents,
  agentTeamChanges,
  agentUsage,
  agentUsageTargets,
  apiKeys,
  memberTeamMembers,
  memberTeams,
  memoryDocuments,
  memoryFolders,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  actorMayManage,
  agentRow,
  managingTeamAllowed,
} from "./agent-admins.ts";
import { lockAgentKeyIssue } from "./api-keys.ts";
import {
  emptiedByTrigger,
  lockTeamsForRule,
  teamHasManager,
} from "./managing-team-keep-one.ts";
import { folderOfFile, memoryFileToldTo } from "./memory-source-readers.ts";
import { lockPeople } from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";
import { liveMember } from "./relations.ts";
import { userDisplayName } from "./user-names.ts";

// Handing an agent to another managing team. Its settings go over as they
// are; what lets it, or someone through it, reach further does not, unless the
// change names it: its own connections, repositories, named owners and API
// keys. Its routines stop, and what its sessions wait on a person for is
// cancelled. All of it is one transaction with the change itself.

export type AgentRef = { workspaceId: string; agentId: string };
type Own<K extends keyof AgentOwnConnections> = Pick<AgentOwnConnections, K>;
type Kept = ReadonlySet<string>;

/** What other domains cut and stop, each under the locks its own writes take. */
export type ManagingTeamParts = {
  connections: {
    own(db: Database, agent: AgentRef): Promise<Own<"secrets" | "mcp_servers">>;
    cut(
      tx: Database,
      agent: AgentRef,
      keep: { secretIds: Kept; serverIds: Kept },
    ): Promise<Own<"secrets" | "mcp_servers">>;
  };
  addresses: {
    own(
      db: Database,
      agent: AgentRef,
    ): Promise<AgentOwnConnections["addresses"]>;
    /** Takes these away and no other. */
    cut(
      tx: Database,
      agent: AgentRef,
      ids: readonly string[],
    ): Promise<AgentOwnConnections["addresses"]>;
  };
  repositories: {
    own(
      db: Database,
      agent: AgentRef,
    ): Promise<AgentOwnConnections["repositories"]>;
    cut(
      tx: Database,
      by: AgentRef & { principal: Principal; userId: string },
      keep: Kept,
    ): Promise<AgentOwnConnections["repositories"]>;
  };
  routines: {
    /** `guest`: only those a guest may know of. */
    countOn(db: Database, agentId: string, guest: boolean): Promise<number>;
    /** Those a change stopped that are still off for it. */
    countStopped(
      db: Database,
      agentId: string,
      guest: boolean,
    ): Promise<number>;
    lock(tx: Database, agentId: string): Promise<void>;
    stop(tx: Database, agentId: string): Promise<string[]>;
  };
  requests: {
    count(db: Database, agentId: string): Promise<number>;
    /** Locks the sessions that wait on a person and answers which. */
    lock(tx: Database, agentId: string): Promise<string[]>;
    cancel(
      tx: Database,
      input: {
        agentId: string;
        sessionIds: readonly string[];
        changeId: string;
        now: Date;
        principal: Principal;
      },
    ): Promise<number>;
  };
  /** The agent's open requests to allow an address. */
  addressRequests: {
    count(db: Database, agentId: string): Promise<number>;
    cancel(
      tx: Database,
      by: AgentRef & { userId: string; changeId: string },
    ): Promise<{ id: string; host: string; port: number }[]>;
  };
  talks: {
    /** Of these teams, those whose talk with the agent shows a message. */
    heldWith(
      db: Database,
      agentId: string,
      teamIds: readonly string[],
    ): Promise<ReadonlySet<string>>;
  };
};

type SetInput = Parameters<ManagingTeamStore["set"]>[0];
type Move = { actor: TeamActor; agentId: string; teamId: string };

/**
 * A column of the enclosing query, for a subquery in its select list: drizzle
 * drops the table's name there, and a subquery's own column would be read.
 */
const outer = (column: AnyPgColumn) => sql`${column}`;

/** The agent's keys that no one revoked. */
const unrevokedKeys = ({ workspaceId, agentId }: AgentRef) =>
  and(
    eq(apiKeys.workspaceId, workspaceId),
    eq(apiKeys.agentId, agentId),
    isNull(apiKeys.revokedAt),
  );
const unexpired = or(
  isNull(apiKeys.expiresAt),
  sql`${apiKeys.expiresAt} > ${DB_NOW}`,
);

async function ownOf(
  db: Database,
  parts: ManagingTeamParts,
  agent: AgentRef,
): Promise<AgentOwnConnections> {
  return {
    ...(await parts.connections.own(db, agent)),
    addresses: await parts.addresses.own(db, agent),
    repositories: await parts.repositories.own(db, agent),
  };
}

/**
 * Whether the actor may hand the agent to the team now, with its row and the
 * team's locked; `unchanged` when the team has it already.
 */
async function judgeMove(
  tx: Database,
  { actor, agentId, teamId: wanted }: Move,
  people: Awaited<ReturnType<typeof lockPeople>>,
) {
  const { workspaceId, userId } = actor;
  const may = await actorMayManage(tx, actor, people, agentId);
  if (may === "no") return { outcome: "actor_inactive" as const };
  if (may === "no_agent") return { outcome: "not_found" as const };
  const [before] = await tx
    .select({ teamId: agents.managingTeamId, kind: agents.kind })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (!before) throw new Error(`agent ${agentId} vanished under its lock`);
  // The assistant is given no team.
  if (before.kind === "assistant") return { outcome: "not_found" as const };
  const teamId = wanted.toLowerCase();
  // The destination is locked as the rule's trigger locks it, before
  // managingTeamAllowed share-locks it: taking the stronger lock second
  // would deadlock two moves to the same team.
  if (UUID.test(teamId) && teamId !== before.teamId) {
    await lockTeamsForRule(tx, [teamId]);
  }
  const manager = roleHolds(people[0]?.role, "agent.managers.manage");
  const allowed = await managingTeamAllowed(tx, workspaceId, teamId, {
    userId,
    manager,
  });
  if (allowed !== "ok") return { outcome: allowed };
  if (before.teamId === teamId) return { outcome: "unchanged" as const };
  if (!(await teamHasManager(tx, teamId))) {
    return { outcome: "team_empty" as const, agentIds: [agentId] };
  }
  return { outcome: "ok" as const, from: before.teamId, to: teamId };
}

/** Whether the person whose manager row is read manages the live team `teamId`. */
const managesTeam = (tx: Database, teamId: string) =>
  inArray(
    agentAdmins.userId,
    tx
      .select({ userId: memberTeamMembers.userId })
      .from(memberTeamMembers)
      .where(
        and(
          eq(memberTeamMembers.teamId, teamId),
          eq(memberTeamMembers.role, "manager" satisfies TeamMemberRole),
          isNull(memberTeamMembers.removedAt),
        ),
      ),
  );

/**
 * The agent's managers named one by one, with whether each manages it through
 * `teamId` anyway once that team has it.
 */
async function namedAdmins(db: Database, agent: AgentRef, teamId: string) {
  const userId = outer(agentAdmins.userId);
  const users = await db
    .select({
      user_id: agentAdmins.userId,
      name: sql<string>`coalesce(${userDisplayName(userId)}, '')`,
      team_names: sql<string[]>`ARRAY(
        SELECT t.name FROM ${memberTeams} t JOIN ${memberTeamMembers} m ON m.team_id = t.id
        WHERE m.user_id = ${userId} AND m.removed_at IS NULL
          AND t.workspace_id = ${agent.workspaceId}::uuid AND t.archived_at IS NULL
        ORDER BY t.name, t.id)`,
      through: sql<boolean>`${managesTeam(db, teamId)}`,
    })
    .from(agentAdmins)
    .where(
      and(
        eq(agentAdmins.workspaceId, agent.workspaceId),
        eq(agentAdmins.agentId, agent.agentId),
      ),
    )
    .orderBy(asc(agentAdmins.createdAt), asc(agentAdmins.userId));
  const teams = await db
    .select({
      team_id: agentAdminTeams.teamId,
      name: memberTeams.name,
      member_count: activeMembers(db),
    })
    .from(agentAdminTeams)
    .innerJoin(memberTeams, eq(memberTeams.id, agentAdminTeams.teamId))
    .where(
      and(
        eq(agentAdminTeams.workspaceId, agent.workspaceId),
        eq(agentAdminTeams.agentId, agent.agentId),
        isNull(memberTeams.archivedAt),
      ),
    )
    .orderBy(asc(memberTeams.name), asc(memberTeams.id));
  return { users, teams };
}

/** The active members of the team the enclosing query reads. */
const activeMembers = (db: Database) =>
  sql<number>`(SELECT count(*)::int FROM ${memberTeamMembers} am
    WHERE am.team_id = ${outer(memberTeams.id)} AND am.removed_at IS NULL
      AND ${liveMember(db, outer(memberTeams.workspaceId), sql`am.user_id`)})`;

async function teamsNamed(db: Database, teamIds: readonly string[]) {
  const rows = await db
    .select({
      team_id: memberTeams.id,
      name: memberTeams.name,
      member_count: activeMembers(db),
    })
    .from(memberTeams)
    .where(inArray(memberTeams.id, [...teamIds]));
  return (teamId: string) => {
    const row = rows.find(({ team_id }) => team_id === teamId);
    if (!row) throw new Error(`team ${teamId} is not readable`);
    return row;
  };
}

/** What a change to `teamId` cuts unless it is told to keep it, as it is now. */
async function atStake(
  tx: Database,
  parts: ManagingTeamParts,
  agent: AgentRef,
  teamId: string,
) {
  const named = await namedAdmins(tx, agent, teamId);
  return {
    connections: await ownOf(tx, parts, agent),
    managers: named.users.flatMap(({ through, ...user }) =>
      through ? [] : [user],
    ),
    additional_teams: named.teams.filter(({ team_id }) => team_id !== teamId),
    api_keys: await tx
      .select({
        id: apiKeys.id,
        name: apiKeys.name,
        created_by_name: userDisplayName(sql`${apiKeys.createdByUserId}`),
        lastUsedAt: apiKeys.lastUsedAt,
      })
      .from(apiKeys)
      .where(and(unrevokedKeys(agent), unexpired))
      .orderBy(asc(apiKeys.createdAt), asc(apiKeys.id)),
  };
}
type AtStake = Awaited<ReturnType<typeof atStake>>;

/** The ids at stake, by the list of `ManagingTeamKeep` that keeps them. */
const idsAtStake = ({ connections, ...rest }: AtStake) =>
  ({
    secret_ids: connections.secrets.map(({ id }) => id),
    address_ids: connections.addresses.map(({ id }) => id),
    mcp_server_ids: connections.mcp_servers.map(({ server_id }) => server_id),
    repository_ids: connections.repositories.map(({ id }) => id),
    manager_user_ids: rest.managers.map(({ user_id }) => user_id),
    additional_team_ids: rest.additional_teams.map(({ team_id }) => team_id),
    api_key_ids: rest.api_keys.map(({ id }) => id),
  }) satisfies Required<ManagingTeamKeep>;

/**
 * Moves whenever the managing team the agent goes `from` or a list at stake
 * does, or where one of its secrets goes.
 */
function revisionOf(stake: AtStake, from: string): string {
  const lists = Object.values(idsAtStake(stake)).map((ids) => ids.sort());
  const hosts = stake.connections.secrets
    .map(({ id, hosts }) => [id, ...hosts.map(addressOf).sort()])
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([from, lists, hosts]))
    .digest("hex");
}

/**
 * Whether the change was decided on another team or other lists. One that names
 * what to keep without the revision it read is taken only if it keeps all:
 * nobody can tell whether what it leaves out was seen. One that names no list
 * asks for all of it to go, whatever it is.
 */
function decidedOnOther(
  stake: AtStake,
  from: string,
  { keep, expectedRevision }: Pick<SetInput, "keep" | "expectedRevision">,
): boolean {
  if (expectedRevision !== undefined)
    return expectedRevision !== revisionOf(stake, from);
  if (Object.keys(keep).length === 0) return false;
  return Object.entries(idsAtStake(stake)).some(([kind, ids]) => {
    const named = kept(keep[kind as keyof ManagingTeamKeep]);
    return ids.some((id) => !named.has(id.toLowerCase()));
  });
}

async function previewMove(
  tx: Database,
  parts: ManagingTeamParts,
  input: Parameters<ManagingTeamStore["preview"]>[0],
): Promise<PreviewManagingTeamResult> {
  const { workspaceId, userId } = input.actor;
  const people = await lockPeople(tx, workspaceId, [userId]);
  const move = await judgeMove(tx, input, people);
  if (move.outcome !== "ok") return move;
  const agent = { workspaceId, agentId: input.agentId };
  const team = await teamsNamed(tx, [move.from, move.to]);
  const stake = await atStake(tx, parts, agent, move.to);
  const [usage] = await tx
    .select({
      scope: agentUsage.scope,
      listed: sql<boolean>`EXISTS (SELECT 1 FROM ${agentUsageTargets} ut
        WHERE ut.agent_id = ${input.agentId}::uuid AND ut.team_id = ${move.from}::uuid)`,
    })
    .from(agentUsage)
    .where(eq(agentUsage.agentId, input.agentId));
  // Everyone's folder, and of the files in none those this person is told of.
  // That another folder has any is told to nobody here.
  const file = sql`${memoryDocuments}`;
  const memory = await tx.$count(
    memoryDocuments,
    and(
      eq(memoryDocuments.workspaceId, workspaceId),
      eq(memoryDocuments.agentId, input.agentId),
      inArray(memoryDocuments.scope, ["agent", "folder"]),
      eq(memoryDocuments.state, "active"),
      sql`(${folderOfFile(file)} IS NULL OR ${memoryDocuments.folderId} IN (
        SELECT mf.id FROM ${memoryFolders} mf
        WHERE mf.agent_id = ${input.agentId}::uuid AND mf.kind = 'everyone'))`,
      memoryFileToldTo(
        tx,
        { agentIds: [], ...input.sees, userId, apiKeyId: null },
        file,
      ),
    ),
  );
  // A guest reads no team's talk, and is not told that there is one to read.
  const talks =
    input.sees && !input.sees.guest
      ? await parts.talks.heldWith(tx, input.agentId, [move.from, move.to])
      : null;
  const { member_count: _, ...from } = team(move.from);
  return {
    outcome: "preview",
    preview: {
      revision: revisionOf(stake, move.from),
      from,
      to: team(move.to),
      ...stake,
      routines_on: await parts.routines.countOn(
        tx,
        input.agentId,
        input.sees?.guest !== undefined,
      ),
      waiting_requests:
        (await parts.requests.count(tx, input.agentId)) +
        (await parts.addressRequests.count(tx, input.agentId)),
      api_keys: stake.api_keys.map(({ lastUsedAt, ...key }) => ({
        ...key,
        last_used_at: lastUsedAt?.toISOString() ?? null,
      })),
      // No row reads as open to the workspace.
      from_team_may_use:
        usage === undefined || usage.scope === "workspace" || usage.listed,
      memory_file_count: memory,
      ...(talks && {
        team_talks: { from: talks.has(move.from), to: talks.has(move.to) },
      }),
    },
  };
}

const kept = (ids: readonly string[] | undefined): Kept =>
  new Set(ids?.map((id) => id.toLowerCase()));

/**
 * Takes the managers named to the agent away but those kept. A manager of the
 * new team, and that team itself, manages the agent through it: their rows
 * always go, and are not among those answered.
 */
async function cutAdmins(
  tx: Database,
  agent: AgentRef,
  teamId: string,
  keep: ManagingTeamKeep,
) {
  const users = kept(keep.manager_user_ids);
  const teams = [...kept(keep.additional_team_ids)];
  const named = await namedAdmins(tx, agent, teamId);
  const goneUsers = named.users.filter(
    ({ user_id, through }) => through || !users.has(user_id),
  );
  if (goneUsers.length > 0) {
    await tx.delete(agentAdmins).where(
      and(
        eq(agentAdmins.workspaceId, agent.workspaceId),
        eq(agentAdmins.agentId, agent.agentId),
        inArray(
          agentAdmins.userId,
          goneUsers.map(({ user_id }) => user_id),
        ),
      ),
    );
  }
  const goneTeams = await tx
    .delete(agentAdminTeams)
    .where(
      and(
        eq(agentAdminTeams.workspaceId, agent.workspaceId),
        eq(agentAdminTeams.agentId, agent.agentId),
        notInArray(
          agentAdminTeams.teamId,
          teams.filter((id) => id !== teamId),
        ),
      ),
    )
    .returning({ teamId: agentAdminTeams.teamId });
  const shown = new Set(named.teams.map(({ team_id }) => team_id));
  return {
    user_ids: goneUsers.flatMap(({ user_id, through }) =>
      through ? [] : [user_id],
    ),
    // A deleted team's row goes too, unsaid.
    team_ids: goneTeams.flatMap((row) =>
      row.teamId === teamId || !shown.has(row.teamId) ? [] : [row.teamId],
    ),
  };
}

const addressOf = ({ host, port }: { host: string; port: number }) =>
  `${host}:${port}`;

/** What of `cut` the agent, with `own` now, does not have again. */
function stillCut(
  cut: AgentOwnConnections,
  own: AgentOwnConnections,
): AgentOwnConnections {
  const names = new Set(own.secrets.map(({ name }) => name));
  const addresses = new Set(own.addresses.map(addressOf));
  const servers = new Set(own.mcp_servers.map(({ server_id }) => server_id));
  const repositories = new Set(own.repositories.map(({ id }) => id));
  return {
    secrets: cut.secrets.filter(({ name }) => !names.has(name)),
    addresses: cut.addresses.filter((one) => !addresses.has(addressOf(one))),
    mcp_servers: cut.mcp_servers.filter(
      ({ server_id }) => !servers.has(server_id),
    ),
    repositories: cut.repositories.filter(({ id }) => !repositories.has(id)),
  };
}

const NOTHING: AgentOwnConnections = {
  secrets: [],
  addresses: [],
  mcp_servers: [],
  repositories: [],
};

type ChangeRow = typeof agentTeamChanges.$inferSelect;

/** What an earlier change cut that no one went through yet, still cut. */
function leftOver(
  earlier: ChangeRow | undefined,
  own: AgentOwnConnections,
): AgentOwnConnections {
  if (!earlier?.record) return NOTHING;
  const { repositories, ...connections } = stillCut(earlier.record.cut, own);
  return {
    ...NOTHING,
    ...(earlier.connectionsReviewedAt === null ? connections : {}),
    ...(earlier.repositoriesReviewedAt === null ? { repositories } : {}),
  };
}

async function setTeam(
  tx: Database,
  parts: ManagingTeamParts,
  input: SetInput,
): Promise<SetManagingTeamResult> {
  const { actor, agentId, keep } = input;
  const { workspaceId, userId, principal } = actor;
  const agent = { workspaceId, agentId };
  // Its keys, its routines and its sessions, then the agent: the order a
  // session start, a run and an answer take them in (requester-locks.ts).
  // The issue lock first keeps a new key out of the set locked here.
  await lockAgentKeyIssue(tx, agentId);
  const people = await lockPeople(tx, workspaceId, [userId]);
  await tx
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(unrevokedKeys(agent))
    .orderBy(apiKeys.id)
    .for("update");
  await parts.routines.lock(tx, agentId);
  const sessionIds = await parts.requests.lock(tx, agentId);
  const move = await judgeMove(tx, input, people);
  if (move.outcome === "unchanged") {
    return { outcome: "unchanged", agent: await agentRow(tx, agentId) };
  }
  if (move.outcome !== "ok") return move;
  // The agent's row is held, under which each of these is added and removed but
  // the addresses: of those only the ones read here are cut below.
  const stake = await atStake(tx, parts, agent, move.to);
  if (decidedOnOther(stake, move.from, input))
    return { outcome: "preview_changed" };

  const [earlier] = await tx
    .select()
    .from(agentTeamChanges)
    .where(eq(agentTeamChanges.agentId, agentId));
  const left = leftOver(earlier, stake.connections);
  // The table's trigger writes the period and the change's row.
  await writeManagingTeam(tx, agentId, move.to);

  const connections = await parts.connections.cut(tx, agent, {
    secretIds: kept(keep.secret_ids),
    serverIds: kept(keep.mcp_server_ids),
  });
  const keptAddresses = kept(keep.address_ids);
  const addresses = await parts.addresses.cut(
    tx,
    agent,
    idsAtStake(stake).address_ids.filter((id) => !keptAddresses.has(id)),
  );
  const repositories = await parts.repositories.cut(
    tx,
    { ...agent, principal, userId },
    new Set(keep.repository_ids),
  );
  const removed = await cutAdmins(tx, agent, move.to, keep);
  const revoked = await tx
    .update(apiKeys)
    .set({ revokedAt: DB_NOW })
    .where(
      and(
        unrevokedKeys(agent),
        notInArray(apiKeys.id, [...kept(keep.api_key_ids)]),
      ),
    )
    .returning({ id: apiKeys.id, live: sql<boolean>`${unexpired}` });
  const routineIds = await parts.routines.stop(tx, agentId);
  const cancelled = await parts.requests.cancel(tx, {
    agentId,
    sessionIds,
    changeId: input.receiptId,
    now: await dbNow(tx),
    principal,
  });
  // After the addresses were cut: one an owner allows meanwhile is the new
  // team's, and stands.
  const addressRequests = await parts.addressRequests.cancel(tx, {
    ...agent,
    userId,
    changeId: input.receiptId,
  });

  const cut = { ...connections, addresses, repositories };
  const record: AgentTeamChangeRecord = {
    cut: {
      secrets: [...left.secrets, ...cut.secrets],
      addresses: [...left.addresses, ...cut.addresses],
      mcp_servers: [...left.mcp_servers, ...cut.mcp_servers],
      repositories: [...left.repositories, ...cut.repositories],
    },
    removed_admins: removed,
    revoked_api_key_count: revoked.filter(({ live }) => live).length,
    cancelled_request_count: cancelled + addressRequests.length,
  };
  await tx
    .update(agentTeamChanges)
    .set({ record })
    .where(eq(agentTeamChanges.agentId, agentId));
  await writeSucceededReceipt(tx, principal, {
    id: input.receiptId,
    operation: "set_agent_managing_team",
    resource: { kind: "agent", id: agentId },
    workspaceId,
    result: {
      from: move.from,
      to: move.to,
      cut: {
        secrets: cut.secrets.map(({ id, name }) => ({ id, name })),
        addresses: cut.addresses.map(({ id, host, port }) => ({
          id,
          host,
          port,
        })),
        mcp_servers: cut.mcp_servers,
        repositories: cut.repositories,
      },
      removed_admins: removed,
      revoked_api_key_ids: revoked.map(({ id }) => id),
      paused_routine_ids: routineIds,
      cancelled_requests: cancelled,
      cancelled_address_requests: addressRequests.map(({ id, host, port }) => ({
        id,
        host,
        port,
      })),
    },
  });
  await notifyPermissionChange(tx, workspaceId);
  return { outcome: "set", agent: await agentRow(tx, agentId) };
}

/**
 * The agent's live keys from before its last change of managing team, when
 * that change was made before any was cut and left them as they were.
 */
const keysFromBefore = (agent: AgentRef) =>
  and(
    unrevokedKeys(agent),
    unexpired,
    sql`${apiKeys.createdAt} <= (SELECT c.changed_at FROM ${agentTeamChanges} c WHERE c.agent_id = ${agent.agentId}::uuid AND c.record IS NULL)`,
  );

async function reviewOf(
  db: Database,
  parts: ManagingTeamParts,
  agent: AgentRef,
  guest: boolean,
): Promise<ManagingTeamReview | null> {
  const [change] = await db
    .select()
    .from(agentTeamChanges)
    .where(
      and(
        eq(agentTeamChanges.workspaceId, agent.workspaceId),
        eq(agentTeamChanges.agentId, agent.agentId),
      ),
    );
  if (!change) return null;
  const { record } = change;
  const own = await ownOf(db, parts, agent);
  const cut = stillCut(record?.cut ?? NOTHING, own);
  const routines = await parts.routines.countStopped(db, agent.agentId, guest);
  const earlierKeys = await db.$count(apiKeys, keysFromBefore(agent));
  const { user_ids: userIds, team_ids: teamIds } = record?.removed_admins ?? {
    user_ids: [],
    team_ids: [],
  };
  const team = await teamsNamed(db, [
    change.fromTeamId,
    change.toTeamId,
    ...teamIds,
  ]);
  const people = await db
    .select({ name: users.displayName })
    .from(users)
    .where(inArray(users.id, userIds))
    .orderBy(asc(users.displayName), asc(users.id));
  const named = (teamId: string) => ({
    team_id: teamId,
    name: team(teamId).name,
  });
  const connectionsCut =
    cut.secrets.length + cut.addresses.length + cut.mcp_servers.length;
  const waits: Record<ManagingTeamReviewPart, boolean> = {
    connections: change.connectionsReviewedAt === null && connectionsCut > 0,
    repositories:
      change.repositoriesReviewedAt === null && cut.repositories.length > 0,
    routines: change.routinesReviewedAt === null && routines > 0,
    api_keys: change.keysReviewedAt === null && earlierKeys > 0,
  };
  return {
    from: named(change.fromTeamId),
    to: named(change.toTeamId),
    changed_at: change.changedAt.toISOString(),
    cut,
    paused_routine_count: routines,
    removed_managers: [
      ...people.flatMap(({ name }) => name ?? []),
      ...teamIds.map((id) => named(id).name),
    ],
    revoked_api_key_count: record?.revoked_api_key_count ?? 0,
    cancelled_request_count: record?.cancelled_request_count ?? 0,
    earlier_api_key_count: earlierKeys,
    to_review: (Object.keys(waits) as ManagingTeamReviewPart[]).filter(
      (part) => waits[part],
    ),
  };
}

const REVIEWED_COLUMN = {
  connections: "connectionsReviewedAt",
  repositories: "repositoriesReviewedAt",
  routines: "routinesReviewedAt",
  api_keys: "keysReviewedAt",
} as const satisfies Record<ManagingTeamReviewPart, keyof ChangeRow>;

export function createPostgresManagingTeamStoreWith(
  db: Database,
  parts: ManagingTeamParts,
): ManagingTeamStore {
  /** The agent's id as it is stored; null for none of the workspace's. */
  const known = async (workspaceId: string, agentId: string) => {
    if (!UUID.test(agentId)) return null;
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(
        and(
          eq(agents.workspaceId, workspaceId),
          eq(agents.id, agentId.toLowerCase()),
          notDeleted(agents),
        ),
      );
    return agent?.id ?? null;
  };
  return {
    async set(input) {
      const agentId = await known(input.actor.workspaceId, input.agentId);
      if (agentId === null) return { outcome: "not_found" };
      return transactionWithBindingRetry(db, (tx) =>
        setTeam(tx, parts, { ...input, agentId }),
      ).catch((error: unknown) => {
        // The trigger refuses only what the store's own count missed.
        const agentIds = emptiedByTrigger(error);
        if (agentIds) return { outcome: "team_empty" as const, agentIds };
        throw error;
      });
    },
    async preview(input) {
      const agentId = await known(input.actor.workspaceId, input.agentId);
      if (agentId === null) return { outcome: "not_found" };
      return db.transaction((tx) =>
        previewMove(tx, parts, { ...input, agentId }),
      );
    },
    async review(workspaceId, rawAgentId, guest = false) {
      const agentId = await known(workspaceId, rawAgentId);
      return agentId === null
        ? null
        : reviewOf(db, parts, { workspaceId, agentId }, guest);
    },
    async markReviewed({
      actor,
      agentId: rawAgentId,
      part,
      changedAt,
      guest = false,
    }) {
      const { workspaceId, userId } = actor;
      const agentId = await known(workspaceId, rawAgentId);
      if (agentId === null) return { outcome: "not_found" };
      const refused = await db.transaction(async (tx) => {
        const people = await lockPeople(tx, workspaceId, [userId]);
        const may = await actorMayManage(tx, actor, people, agentId);
        if (may === "no") return { outcome: "actor_inactive" as const };
        if (may === "no_agent") return { outcome: "not_found" as const };
        const column = REVIEWED_COLUMN[part];
        const marked = await tx
          .update(agentTeamChanges)
          .set({ [column]: DB_NOW })
          .where(
            and(
              eq(agentTeamChanges.agentId, agentId),
              isNull(agentTeamChanges[column]),
              // As it was shown, to the millisecond.
              sql`date_trunc('milliseconds', ${agentTeamChanges.changedAt}) = ${changedAt}::timestamptz`,
            ),
          )
          .returning({ agentId: agentTeamChanges.agentId });
        if (part !== "api_keys" || marked.length === 0) return null;
        const keys = await tx
          .select({ id: apiKeys.id })
          .from(apiKeys)
          .where(keysFromBefore({ workspaceId, agentId }))
          .orderBy(apiKeys.id);
        if (keys.length === 0) return null;
        await writeSucceededReceipt(tx, actor.principal, {
          operation: "keep_agent_api_keys",
          resource: { kind: "agent", id: agentId },
          workspaceId,
          result: { api_key_ids: keys.map(({ id }) => id) },
        });
        return null;
      });
      return (
        refused ?? {
          outcome: "reviewed",
          review: await reviewOf(db, parts, { workspaceId, agentId }, guest),
        }
      );
    },
  };
}
