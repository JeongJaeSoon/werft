import {
  type RelationTo,
  relationHolds,
  TEAM_MEMBER_ROLE_VALUES,
  type TeamMemberRole,
} from "@werft-ai/contracts";
import { rolesHolding } from "@werft-ai/platform";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { UUID } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agents,
  agentTeamPeriods,
  agentUsage,
  agentUsageTargets,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
} from "../schema.ts";

// Aliased: callers pass an outer `agents.id` as `agentId`.
const managed = alias(agents, "managed_agent");
const publishedAgent = alias(agents, "published_agent");

/** What is asked of a person's place at an agent; use of it is `agentUsable`. */
export type AgentTeamNeed = Exclude<RelationTo<"agent">, "member">;

/**
 * What a role in a team makes its holder to the agents the team is on, as
 * their managing team or as one added. The holding team of migration 0243 has
 * its own row: whoever is in it keeps seeing the agents no team was named
 * for, and does nothing on them.
 */
const THROUGH_TEAM = {
  staffing: { manager: "manager", member: "team_member" },
  holding: { manager: "manager", member: "team_viewer" },
} as const satisfies Record<string, Record<TeamMemberRole, AgentTeamNeed>>;
export type TeamKind = keyof typeof THROUGH_TEAM;

/**
 * The one judgement of a live member row. A role this does not know makes
 * nobody anything, and before an agent is published those who only see it
 * do not.
 */
export function agentRelationThrough(
  role: string,
  team: TeamKind,
  published: boolean,
): AgentTeamNeed | null {
  const known = TEAM_MEMBER_ROLE_VALUES.find((value) => value === role);
  if (known === undefined) return null;
  const relation = THROUGH_TEAM[team][known];
  return relation === "team_viewer" && !published ? null : relation;
}

/**
 * True where `userId` holds `needed`, or more, to `agentId` in `workspaceId`:
 * named on the agent, or by their role in a live team the agent is on
 * (`agentRelationThrough`). Teams are read here, at the decision, never
 * cached. Whether the person is still a live member of the workspace, and
 * what they are to it, is the caller's to join.
 */
export function hasAgentRelation(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
  needed: AgentTeamNeed,
): SQL {
  const madeBy = (team: TeamKind, published: boolean) =>
    inArray(
      memberTeamMembers.role,
      TEAM_MEMBER_ROLE_VALUES.filter((role) =>
        relationHolds(
          "agent",
          agentRelationThrough(role, team, published),
          needed,
        ),
      ),
    );
  const liveTeam = (teamId: SQLWrapper) =>
    and(eq(memberTeams.id, teamId), isNull(memberTeams.archivedAt));
  const memberOf = (teamId: SQLWrapper) =>
    and(
      eq(memberTeamMembers.teamId, teamId),
      eq(memberTeamMembers.userId, userId),
      isNull(memberTeamMembers.removedAt),
    );
  const named = db
    .select({ one: sql`1` })
    .from(agentAdmins)
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        eq(agentAdmins.agentId, agentId),
        eq(agentAdmins.userId, userId),
      ),
    );
  const viaAdded = db
    .select({ one: sql`1` })
    .from(agentAdminTeams)
    .innerJoin(memberTeams, liveTeam(agentAdminTeams.teamId))
    .innerJoin(memberTeamMembers, memberOf(agentAdminTeams.teamId))
    .where(
      and(
        eq(agentAdminTeams.workspaceId, workspaceId),
        eq(agentAdminTeams.agentId, agentId),
        madeBy("staffing", true),
      ),
    );
  const viaManaging = db
    .select({ one: sql`1` })
    .from(managed)
    .innerJoin(memberTeams, liveTeam(managed.managingTeamId))
    .innerJoin(memberTeamMembers, memberOf(managed.managingTeamId))
    .where(
      and(
        eq(managed.workspaceId, workspaceId),
        eq(managed.id, agentId),
        or(
          and(eq(memberTeams.holdsUnassigned, false), madeBy("staffing", true)),
          and(
            eq(memberTeams.holdsUnassigned, true),
            or(
              madeBy("holding", false),
              and(isNotNull(managed.activeReleaseId), madeBy("holding", true)),
            ),
          ),
        ),
      ),
    );
  return or(exists(named), exists(viaAdded), exists(viaManaging)) as SQL;
}

/** True where `userId`, a live member, staffs `agentId`, or manages it. */
export function staffsAgent(
  db: Database,
  workspaceId: string,
  userId: string,
  agentId: SQLWrapper,
): SQL {
  return and(
    liveMember(db, workspaceId, userId),
    hasAgentRelation(db, workspaceId, userId, agentId, "team_member"),
  ) as SQL;
}

/**
 * The strongest relation `userId` has to `agentId` as a live member of the
 * workspace (`hasAgentRelation`); null for none.
 */
export function agentRelationOf(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
) {
  const holds = (needed: AgentTeamNeed) =>
    hasAgentRelation(db, workspaceId, userId, agentId, needed);
  return sql<AgentTeamNeed | null>`(CASE
    WHEN NOT ${liveMember(db, workspaceId, userId)} THEN NULL
    WHEN ${holds("manager")} THEN 'manager'
    WHEN ${holds("team_member")} THEN 'team_member'
    WHEN ${holds("team_viewer")} THEN 'team_viewer' END)`;
}

/**
 * Those of `agentIds` that `userId`, a live member, holds `needed` or more
 * to. A list that offers what only such a person may do reads the same set
 * the action is judged by, so it never offers what the action then refuses.
 */
export async function agentsHeldBy(
  db: Database,
  workspaceId: string,
  userId: string,
  agentIds: readonly string[],
  needed: AgentTeamNeed,
): Promise<Set<string>> {
  if (agentIds.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        inArray(agents.id, [...agentIds]),
        liveMember(db, workspaceId, userId),
        hasAgentRelation(db, workspaceId, userId, agents.id, needed),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

const staffRow = alias(memberships, "staff_membership");
const staffUser = alias(users, "staff_user");

/**
 * True where someone live holds `needed`, or more, to `agentId`: an enabled
 * user, an enabled member of `workspaceId`. The workspace's owners do not
 * count unless it holds for them too.
 */
export function someoneHolds(
  db: Database,
  workspaceId: string | SQLWrapper,
  agentId: string | SQLWrapper,
  needed: AgentTeamNeed,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(staffRow)
      .innerJoin(
        staffUser,
        and(eq(staffUser.id, staffRow.userId), isNull(staffUser.disabledAt)),
      )
      .where(
        and(
          eq(staffRow.workspaceId, workspaceId),
          isNull(staffRow.disabledAt),
          hasAgentRelation(db, workspaceId, staffRow.userId, agentId, needed),
        ),
      ),
  );
}

/**
 * Whether the selected agent has no live manager now. An archived agent runs
 * nothing, so it never lacks one.
 */
export function withoutManager(db: Database) {
  return sql<boolean>`(${agents.status} <> 'archived' and not ${someoneHolds(db, agents.workspaceId, agents.id, "manager")})`;
}

/**
 * The relation `userId`, a live member of the workspace, has to one of its
 * live teams; null for none.
 */
export async function teamRelationOf(
  db: Database,
  workspaceId: string,
  teamId: string,
  userId: string,
): Promise<TeamMemberRole | null> {
  const [row] = await db
    .select({ role: memberTeamMembers.role })
    .from(memberTeamMembers)
    .innerJoin(memberTeams, eq(memberTeams.id, memberTeamMembers.teamId))
    .where(
      and(
        eq(memberTeams.workspaceId, workspaceId),
        eq(memberTeams.id, teamId.toLowerCase()),
        isNull(memberTeams.archivedAt),
        eq(memberTeamMembers.userId, userId.toLowerCase()),
        isNull(memberTeamMembers.removedAt),
        liveMember(db, workspaceId, userId.toLowerCase()),
      ),
    );
  return TEAM_MEMBER_ROLE_VALUES.find((role) => role === row?.role) ?? null;
}

const adminRow = alias(memberships, "admin_membership");

/** `userId` is an owner of `workspaceId`. */
export function workspaceAdmin(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(adminRow)
      .where(
        and(
          eq(adminRow.workspaceId, workspaceId),
          eq(adminRow.userId, userId),
          inArray(adminRow.role, rolesHolding("agent.manage")),
        ),
      ),
  );
}

/** True where `agentId` has an active release: it is published. */
function agentPublished(db: Database, agentId: string | SQLWrapper): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(publishedAgent)
      .where(
        and(
          eq(publishedAgent.id, agentId),
          isNotNull(publishedAgent.activeReleaseId),
        ),
      ),
  );
}

/**
 * True where `userId`, a live member of `workspaceId`, is inside `agentId`:
 * an owner of the workspace, or someone it is seen by through a team or its
 * own list (`hasAgentRelation`).
 */
export function insideAgent(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
): SQL {
  return and(
    liveMember(db, workspaceId, userId),
    or(
      workspaceAdmin(db, workspaceId, userId),
      hasAgentRelation(db, workspaceId, userId, agentId, "team_viewer"),
    ),
  ) as SQL;
}

const usageScope = alias(agentUsage, "usage_scope");
const usageTarget = alias(agentUsageTargets, "usage_target");
const usageTeam = alias(memberTeams, "usage_team");
const usageMember = alias(memberTeamMembers, "usage_member");

/**
 * The one SQL answer to "may this requester use this agent": the
 * session start's re-decision (`usageOf` in agent-usage.ts, which parity
 * tests run against this on the same rows), `GET /v1/usable-agents` and the
 * hiding of a private agent all read it.
 *
 * True where the key is bound to this very agent; or the agent is published
 * and open to the workspace (no usage row reads as open); or the requester is
 * a live member of the workspace and is inside the agent (`insideAgent`) or,
 * the agent published, in a live team the agent lists. A usage row without a team (a user row) lists no one. A
 * requester with no person and no matching key uses nothing private.
 */
export function agentUsable(
  db: Database,
  workspaceId: string | SQLWrapper,
  who: { userId: string | SQLWrapper | null; keyAgentId: string | null },
  agentId: string | SQLWrapper,
): SQL {
  const closed = exists(
    db
      .select({ one: sql`1` })
      .from(usageScope)
      .where(
        and(eq(usageScope.agentId, agentId), ne(usageScope.scope, "workspace")),
      ),
  );
  // An unpublished agent is open to no one by its usage (agent key aside):
  // only those `insideAgent` lets through, who reach it before publish.
  const branches: SQL[] = [
    and(sql`NOT ${closed}`, agentPublished(db, agentId)) as SQL,
  ];
  // A malformed id names nobody; it must not reach a uuid comparison.
  if (who.keyAgentId !== null && UUID.test(who.keyAgentId)) {
    branches.push(sql`${agentId} = ${who.keyAgentId.toLowerCase()}::uuid`);
  }
  if (
    who.userId !== null &&
    (typeof who.userId !== "string" || UUID.test(who.userId))
  ) {
    const userId =
      typeof who.userId === "string" ? who.userId.toLowerCase() : who.userId;
    const listed = exists(
      db
        .select({ one: sql`1` })
        .from(usageTarget)
        .innerJoin(
          usageTeam,
          and(
            eq(usageTeam.id, usageTarget.teamId),
            isNull(usageTeam.archivedAt),
          ),
        )
        .innerJoin(
          usageMember,
          and(
            eq(usageMember.teamId, usageTarget.teamId),
            isNull(usageMember.removedAt),
          ),
        )
        .where(
          and(eq(usageTarget.agentId, agentId), eq(usageMember.userId, userId)),
        ),
    );
    branches.push(
      insideAgent(db, workspaceId, userId, agentId),
      and(
        liveMember(db, workspaceId, userId),
        listed,
        agentPublished(db, agentId),
      ) as SQL,
    );
  }
  return or(...branches) as SQL;
}

const heldAgent = alias(agents, "held_agent");
const heldTeam = alias(memberTeams, "held_team");

/** Who a name is for: a session's viewer is one. */
export type NameReader = {
  userId: string | null;
  keyAgentId?: string | null | undefined;
  /** Set for a person held to the workspace's Slack guest setting. */
  guest?: unknown;
};

/**
 * The one answer to "is this agent named to `who`", its id included: every
 * read that lists sessions, usage or requests by agent asks it. A person is
 * told of the agents they may use (`agentUsable`; a guest, of those they are
 * inside), and of two whose sessions reach them (session-team.ts) though its
 * own page stays closed: one the holding team of migration 0243 still holds,
 * and one a team they are in managed before. A key no person stands behind is
 * told of its own agent alone.
 */
export function agentNamedInSession(
  db: Database,
  workspaceId: string | SQLWrapper,
  who: NameReader,
  agentId: string | SQLWrapper,
): SQL {
  const keyAgentId = who.keyAgentId ?? null;
  const own =
    keyAgentId !== null && UUID.test(keyAgentId)
      ? sql`${agentId} = ${keyAgentId.toLowerCase()}::uuid`
      : sql`false`;
  if (who.userId === null || !UUID.test(who.userId)) return own;
  const userId = who.userId.toLowerCase();
  const held = exists(
    db
      .select({ one: sql`1` })
      .from(heldAgent)
      .innerJoin(heldTeam, eq(heldTeam.id, heldAgent.managingTeamId))
      .where(
        and(eq(heldAgent.id, agentId), eq(heldTeam.holdsUnassigned, true)),
      ),
  );
  const managedBefore = exists(
    db
      .select({ one: sql`1` })
      .from(agentTeamPeriods)
      .innerJoin(
        heldTeam,
        and(
          eq(heldTeam.id, agentTeamPeriods.teamId),
          isNull(heldTeam.archivedAt),
        ),
      )
      .innerJoin(
        memberTeamMembers,
        and(
          eq(memberTeamMembers.teamId, heldTeam.id),
          isNull(memberTeamMembers.removedAt),
        ),
      )
      .where(
        and(
          eq(agentTeamPeriods.agentId, agentId),
          sql`${agentTeamPeriods.endedAt} < 'infinity'`,
          eq(memberTeamMembers.userId, userId),
        ),
      ),
  );
  return or(
    own,
    and(
      liveMember(db, workspaceId, userId),
      or(
        who.guest === undefined
          ? agentUsable(db, workspaceId, { userId, keyAgentId }, agentId)
          : insideAgent(db, workspaceId, userId, agentId),
        held,
        managedBefore,
      ),
    ),
  ) as SQL;
}

/** Those of `listed` that `who` is told by name; a null is no agent. */
export async function agentsNamedInSessions(
  db: Database,
  who: NameReader,
  listed: readonly (string | null)[],
): Promise<Set<string>> {
  const agentIds = [...new Set(listed.filter((id) => id !== null))];
  if (agentIds.length === 0) return new Set();
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        inArray(agents.id, agentIds),
        agentNamedInSession(db, agents.workspaceId, who, agents.id),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** The workspace's agents `who` is not told of by name. */
export async function agentsHiddenFrom(
  db: Database,
  workspaceId: string,
  who: NameReader,
): Promise<string[]> {
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        not(agentNamedInSession(db, workspaceId, who, agents.id)),
      ),
    );
  return rows.map((row) => row.id);
}

/** True while `userId` is an enabled member of `workspaceId`: a disabled member is no one to an agent. */
export function liveMember(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, userId),
          isNull(memberships.disabledAt),
          isNull(users.disabledAt),
        ),
      ),
  );
}
