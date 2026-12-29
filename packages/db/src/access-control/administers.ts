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
import { rowsOf } from "../statement-rows.ts";

// Aliased: callers pass an outer `agents.id` as `agentId`.
const managed = alias(agents, "managed_agent");

/**
 * Whether a live row of `role` in an agent's managing team makes one of its
 * owners: any role, save in the holding team of migration 0243, whose members
 * hold its agents' old sessions only and where just a lead administers.
 */
export function adminByManagingRole(
  role: string,
  holdsUnassigned: boolean,
): boolean {
  return role === "lead" || !holdsUnassigned;
}

// The agent's managing team, live, and the person's live row in it; with
// `admin`, only a row that makes them its owner (adminByManagingRole).
function inManagingTeam(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
  admin: boolean,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(managed)
      .innerJoin(
        memberTeams,
        and(
          eq(memberTeams.id, managed.managingTeamId),
          isNull(memberTeams.archivedAt),
        ),
      )
      .innerJoin(
        memberTeamMembers,
        and(
          eq(memberTeamMembers.teamId, managed.managingTeamId),
          isNull(memberTeamMembers.removedAt),
          admin
            ? or(
                eq(memberTeamMembers.role, "lead"),
                eq(memberTeams.holdsUnassigned, false),
              )
            : undefined,
        ),
      )
      .where(
        and(
          eq(managed.workspaceId, workspaceId),
          eq(managed.id, agentId),
          eq(memberTeamMembers.userId, userId),
        ),
      ),
  );
}

// Owner through a team, as two joins from agent_admin_teams: the team, live,
// and a live member row in it.
export const liveAdminTeam = () =>
  and(
    eq(memberTeams.id, agentAdminTeams.teamId),
    isNull(memberTeams.archivedAt),
  );
export const liveAdminTeamMember = () =>
  and(
    eq(memberTeamMembers.teamId, agentAdminTeams.teamId),
    isNull(memberTeamMembers.removedAt),
  );

/**
 * True where `userId` administers `agentId` in `workspaceId`: a manager row of
 * their own, a live additional team they are a live member of, or a live member of
 * the agent's live managing team (`adminByManagingRole`). Team membership is read here, at the decision,
 * never cached. Whether the person is still a live member of the workspace is
 * the caller's to join.
 */
export function administers(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
): SQL {
  const direct = db
    .select({ one: sql`1` })
    .from(agentAdmins)
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        eq(agentAdmins.agentId, agentId),
        eq(agentAdmins.userId, userId),
      ),
    );
  const viaTeam = db
    .select({ one: sql`1` })
    .from(agentAdminTeams)
    .innerJoin(memberTeams, liveAdminTeam())
    .innerJoin(memberTeamMembers, liveAdminTeamMember())
    .where(
      and(
        eq(agentAdminTeams.workspaceId, workspaceId),
        eq(agentAdminTeams.agentId, agentId),
        eq(memberTeamMembers.userId, userId),
      ),
    );
  return or(
    exists(direct),
    exists(viaTeam),
    inManagingTeam(db, workspaceId, userId, agentId, true),
  ) as SQL;
}

/**
 * The agents of `agentIds` whose owner `userId` is as a live member: the
 * agent manager actions the policy grants beyond a role, `binding.approve`
 * among them, read through here one agent at a time. A list that offers what
 * only an agent's manager may do reads the same set, so it never offers what
 * the action then refuses.
 */
export async function agentsAdministeredBy(
  db: Database,
  workspaceId: string,
  userId: string,
  agentIds: readonly string[],
): Promise<Set<string>> {
  if (agentIds.length === 0) return new Set();
  const rows = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, workspaceId),
        inArray(agents.id, [...agentIds]),
        administersAsLiveMember(db, workspaceId, userId, agents.id),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** agentsAdministeredBy's test, for an agent id the enclosing query reads. */
export function administersAsLiveMember(
  db: Database,
  workspaceId: string,
  userId: string,
  agentId: SQLWrapper,
): SQL {
  return and(
    liveMember(db, workspaceId, userId),
    administers(db, workspaceId, userId, agentId),
  ) as SQL;
}

const ownerRow = alias(memberships, "owner_membership");
const ownerUser = alias(users, "owner_user");

/**
 * True where someone live administers `agentId`: an enabled user, an enabled
 * member of `workspaceId`, for whom `administers` holds. Workspace owners and
 * owners do not count unless it holds for them too. Negated, it is what makes
 * an agent ownerless.
 */
export function hasOwner(
  db: Database,
  workspaceId: string | SQLWrapper,
  agentId: string | SQLWrapper,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(ownerRow)
      .innerJoin(
        ownerUser,
        and(eq(ownerUser.id, ownerRow.userId), isNull(ownerUser.disabledAt)),
      )
      .where(
        and(
          eq(ownerRow.workspaceId, workspaceId),
          isNull(ownerRow.disabledAt),
          administers(db, workspaceId, ownerRow.userId, agentId),
        ),
      ),
  );
}

/**
 * Whether no one live administers the selected agent now (`hasOwner`). An
 * archived agent runs nothing, so it is never ownerless; nor is the
 * assistant, which the workspace's managers look after.
 */
export function ownerlessNow(db: Database) {
  return sql<boolean>`(${agents.kind} <> 'assistant' and ${agents.status} <> 'archived' and not ${hasOwner(db, agents.workspaceId, agents.id)})`;
}

const managerRow = alias(memberships, "manager_membership");
const publishedAgent = alias(agents, "published_agent");

/** `userId` is an owner of `workspaceId`. */
export function workspaceManager(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(managerRow)
      .where(
        and(
          eq(managerRow.workspaceId, workspaceId),
          eq(managerRow.userId, userId),
          inArray(managerRow.role, rolesHolding("agent.manage")),
        ),
      ),
  );
}

/** True where `agentId` has an active release: it is published. */
export function agentPublished(
  db: Database,
  agentId: string | SQLWrapper,
): SQL {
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
 * The one answer to "may `userId` reach this agent at all, published or
 * not": it is published, or they administer it, or they are a workspace
 * owner. `insideAgent`, `agentUsable`, the locked re-judgements
 * (requester-locks.ts) and the usage facts (agent-usage.ts) all hold to it,
 * so an unpublished agent is hidden from its usage teams and from the holding
 * team's members who are not its lead on every path alike.
 */
export function reachesBeforePublish(
  db: Database,
  workspaceId: string | SQLWrapper,
  userId: string | SQLWrapper,
  agentId: string | SQLWrapper,
): SQL {
  return or(
    agentPublished(db, agentId),
    administers(db, workspaceId, userId, agentId),
    workspaceManager(db, workspaceId, userId),
  ) as SQL;
}

/** `reachesBeforePublish` read now, over the rows the caller already holds. */
export async function reachesBeforePublishNow(
  tx: Database,
  workspaceId: string,
  userId: string,
  agentId: string,
): Promise<boolean> {
  const result = await tx.execute(
    sql`select ${reachesBeforePublish(tx, workspaceId, userId, agentId)} as ok`,
  );
  return rowsOf<{ ok: boolean }>(result)[0]?.ok === true;
}

/**
 * True where `userId`, a live member of `workspaceId`, is inside `agentId`:
 * an owner, one of its owners (`administers`), or a live member of
 * its live managing team once the agent is published (`reachesBeforePublish`).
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
      workspaceManager(db, workspaceId, userId),
      administers(db, workspaceId, userId, agentId),
      inManagingTeam(db, workspaceId, userId, agentId, false),
    ),
    reachesBeforePublish(db, workspaceId, userId, agentId),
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
    and(
      sql`NOT ${closed}`,
      agentPublished(db, agentId),
      // The assistant works for a person and no one else.
      who.userId === null
        ? sql`NOT EXISTS (SELECT 1 FROM agents own WHERE own.id = ${agentId} AND own.kind = 'assistant')`
        : undefined,
    ) as SQL,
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

/** True while `userId` is an enabled member of `workspaceId`: a disabled member administers nothing. */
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
