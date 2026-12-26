import { type RelationTo, relationHolds } from "@werft-ai/contracts";
import type { TeamStanding } from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agents,
  memberTeamMembers,
  memberTeams,
} from "../schema.ts";
import {
  type AgentTeamNeed,
  agentRelationThrough,
  type TeamKind,
} from "./relations.ts";

type Reader = Pick<Database, "select">;

type Lockable<R> = PromiseLike<R> & {
  for(strength: "share"): PromiseLike<R>;
};

/** The agent's columns a reading rests on, of a row the caller holds. */
export const relationColumns = {
  id: agents.id,
  managingTeamId: agents.managingTeamId,
  activeReleaseId: agents.activeReleaseId,
};
export type RelationAgent = {
  id: string;
  managingTeamId: string;
  activeReleaseId: string | null;
};

type AgentStandingRead = {
  /** The strongest relation the person has to the agent; null for none. */
  relation: AgentTeamNeed | null;
  /** Named on the agent itself as one of its managers. */
  named: boolean;
  /** By the teams the agent is on: the added ones by id, then its own. */
  teams: TeamStanding[];
  /** Those of the teams read that are not archived. */
  liveTeams: ReadonlySet<string>;
  /** The person's role in each live team read, by its id. */
  roleIn: ReadonlyMap<string, string>;
};

/**
 * Who `userId` is to the agent, row by row. `hasAgentRelation` is the same
 * answer as one condition, and relations.test.ts holds the two to each other.
 * With `lock` each row it rests on is taken FOR SHARE, so a change of it
 * waits for this transaction or is seen by it, in the one order every such
 * write takes them (requester-locks.ts): the person's own row → every team,
 * `alsoTeams` among them, in id order → the added teams' rows → the person's
 * member rows. The caller holds the agent row, which a change of the agent's
 * managers or teams takes first.
 */
export async function readAgentStanding(
  tx: Reader,
  input: {
    workspaceId: string;
    agent: RelationAgent;
    userId: string;
    /** Teams the caller has a question of its own about. */
    alsoTeams?: readonly string[];
    lock: boolean;
  },
): Promise<AgentStandingRead> {
  const { workspaceId, agent, userId, alsoTeams = [], lock } = input;
  const run = <R>(query: Lockable<R>): PromiseLike<R> =>
    lock ? query.for("share") : query;
  const [own] = await run(
    tx
      .select({ userId: agentAdmins.userId })
      .from(agentAdmins)
      .where(
        and(
          eq(agentAdmins.workspaceId, workspaceId),
          eq(agentAdmins.agentId, agent.id),
          eq(agentAdmins.userId, userId),
        ),
      ),
  );
  const named = own !== undefined;
  // Nothing holds more than a manager, so no team changes the answer.
  if (named && alsoTeams.length === 0) {
    return {
      relation: "manager",
      named,
      teams: [],
      liveTeams: new Set<string>(),
      roleIn: new Map<string, string>(),
    };
  }
  const added = (
    await tx
      .select({ teamId: agentAdminTeams.teamId })
      .from(agentAdminTeams)
      .where(
        and(
          eq(agentAdminTeams.workspaceId, workspaceId),
          eq(agentAdminTeams.agentId, agent.id),
        ),
      )
  ).map((row) => row.teamId);
  const { liveTeams, holding } = await liveTeamsOf(tx, {
    workspaceId,
    teamIds: [...alsoTeams, ...added, agent.managingTeamId],
    lock,
  });
  const liveAdded = added.filter((id) => liveTeams.has(id));
  // A team taken off the agent since it was read above is not on it any more.
  const onAgent =
    !lock || liveAdded.length === 0
      ? liveAdded
      : (
          await tx
            .select({ teamId: agentAdminTeams.teamId })
            .from(agentAdminTeams)
            .where(
              and(
                eq(agentAdminTeams.workspaceId, workspaceId),
                eq(agentAdminTeams.agentId, agent.id),
                inArray(agentAdminTeams.teamId, liveAdded),
              ),
            )
            .orderBy(asc(agentAdminTeams.teamId))
            .for("share")
        ).map((row) => row.teamId);
  const roleIn = await rolesInTeams(tx, { userId, teamIds: liveTeams, lock });
  const published = agent.activeReleaseId !== null;
  const through = (teamId: string, kind: TeamKind): TeamStanding[] => {
    const role = roleIn.get(teamId);
    const relation =
      role === undefined ? null : agentRelationThrough(role, kind, published);
    return relation === null ? [] : [{ teamId, relation }];
  };
  const teams = [
    ...[...onAgent].sort().flatMap((id) => through(id, "staffing")),
    ...through(
      agent.managingTeamId,
      holding.has(agent.managingTeamId) ? "holding" : "staffing",
    ),
  ];
  return {
    relation: named ? "manager" : strongest(teams),
    named,
    teams,
    liveTeams,
    roleIn,
  };
}

const strongest = (teams: readonly TeamStanding[]) =>
  teams.reduce<AgentTeamNeed | null>(
    (held, { relation }) =>
      relationHolds("agent", held, relation) ? held : relation,
    null,
  );

/** Those of `teamIds` not archived, read in id order, and which hold. */
export async function liveTeamsOf(
  tx: Reader,
  input: { workspaceId: string; teamIds: readonly string[]; lock: boolean },
): Promise<{ liveTeams: Set<string>; holding: Set<string> }> {
  const teamIds = [...new Set(input.teamIds)].sort();
  const query = tx
    .select({ id: memberTeams.id, holds: memberTeams.holdsUnassigned })
    .from(memberTeams)
    .where(
      and(
        eq(memberTeams.workspaceId, input.workspaceId),
        inArray(memberTeams.id, teamIds),
        isNull(memberTeams.archivedAt),
      ),
    )
    .orderBy(asc(memberTeams.id));
  const rows =
    teamIds.length === 0 ? [] : await (input.lock ? query.for("share") : query);
  return {
    liveTeams: new Set(rows.map((row) => row.id)),
    holding: new Set(rows.flatMap((row) => (row.holds ? [row.id] : []))),
  };
}

/** The person's role in each of `teamIds` they are in now. */
export async function rolesInTeams(
  tx: Reader,
  input: { userId: string; teamIds: ReadonlySet<string>; lock: boolean },
): Promise<Map<string, string>> {
  const query = tx
    .select({ teamId: memberTeamMembers.teamId, role: memberTeamMembers.role })
    .from(memberTeamMembers)
    .where(
      and(
        inArray(memberTeamMembers.teamId, [...input.teamIds]),
        eq(memberTeamMembers.userId, input.userId),
        isNull(memberTeamMembers.removedAt),
      ),
    )
    .orderBy(asc(memberTeamMembers.id));
  const rows =
    input.teamIds.size === 0
      ? []
      : await (input.lock ? query.for("share") : query);
  return new Map(rows.map((row) => [row.teamId, row.role]));
}

/**
 * Whether `userId` holds `needed`, or more, to the agent, inside a write: the
 * rows that make it true are share-locked (`readAgentStanding`).
 *
 * The agent row first. A write that then changes the agent, or what hangs on
 * it, takes it FOR NO KEY UPDATE, as changes of its managers and its teams
 * do: those queue behind this write instead of crossing it. Callers lock the
 * acting person (lockedRole, lockPeople) before calling.
 */
export async function lockedHoldsAgent(
  tx: Database,
  at: { workspaceId: string; agentId: string; userId: string },
  needed: RelationTo<"agent">,
  strength: "no key update" | "share" = "no key update",
): Promise<boolean> {
  const [agent] = await tx
    .select(relationColumns)
    .from(agents)
    .where(
      and(eq(agents.workspaceId, at.workspaceId), eq(agents.id, at.agentId)),
    )
    .for(strength);
  if (!agent) return false;
  const { relation } = await readAgentStanding(tx, {
    workspaceId: at.workspaceId,
    agent,
    userId: at.userId,
    lock: true,
  });
  return relationHolds("agent", relation, needed);
}
