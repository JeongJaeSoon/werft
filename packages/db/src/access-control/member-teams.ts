import type { TeamMemberRole } from "@werft-ai/contracts";
import type {
  BudgetLimit,
  Team,
  TeamActor,
  TeamLead,
  TeamMember,
  TeamMembershipResult,
  TeamPage,
  TeamStore,
} from "@werft-ai/platform";
import { MANAGEMENT_ROLES, receiptActorOf } from "@werft-ai/platform";
import {
  and,
  asc,
  count,
  eq,
  exists,
  inArray,
  isNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { containsPattern, findPgError, UUID } from "../control-shared.ts";
import {
  decodeTeamCursor,
  encodeTeamCursor,
  type TeamCursor,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
import {
  budgetDaysOf,
  budgetLimitRowOf,
  budgetUsageOf,
  saveBudgetLimit,
  toStoredCost,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import {
  agentAdminTeams,
  agentCallerLimits,
  agents,
  agentUsage,
  agentUsageTargets,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
} from "../schema.ts";
import { insertPrincipalReceipt, usageEstimated } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { agentsLeftEmpty, emptiedByTrigger } from "./managing-team-keep-one.ts";
import { lockPeople } from "./people-locks.ts";

// Teams. Lock order, everywhere here: the people involved (users, then
// memberships, in user_id order), the team, then team member rows — the order
// the rest of the identity writes take.

// Team lists page by (name, id), so a team renamed mid-walk can show again
// or not at all; the rest show exactly once.
const after = (cursor: TeamCursor | null) =>
  cursor
    ? sql`(${memberTeams.name}, ${memberTeams.id}) > (${cursor.name}::text, ${cursor.id}::uuid)`
    : undefined;

// Rows read with limit + 1: the extra one only says whether another page exists.
function pageOf<T extends { id: string; name: string }>(
  rows: T[],
  limit: number,
): TeamPage<T> {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      rows.length > limit && last
        ? encodeTeamCursor({ name: last.name, id: last.id })
        : null,
  };
}

// The live teams a person is in now, narrowed by `also`.
function joinedTeams(
  db: Database,
  workspaceId: string,
  userId: string,
  also: SQL | undefined,
) {
  const user = userId.toLowerCase();
  return db
    .select({
      id: memberTeams.id,
      name: memberTeams.name,
      role: sql<TeamMemberRole>`${memberTeamMembers.role}`,
    })
    .from(memberTeams)
    .innerJoin(
      memberTeamMembers,
      and(
        eq(memberTeamMembers.teamId, memberTeams.id),
        eq(memberTeamMembers.userId, user),
        isNull(memberTeamMembers.removedAt),
      ),
    )
    .where(
      and(
        eq(memberTeams.workspaceId, workspaceId),
        isNull(memberTeams.archivedAt),
        // A disabled member belongs to nothing.
        exists(
          db
            .select({ one: sql`1` })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .where(
              and(
                eq(memberships.workspaceId, workspaceId),
                eq(memberships.userId, user),
                isNull(memberships.disabledAt),
                isNull(users.disabledAt),
              ),
            ),
        ),
        also,
      ),
    );
}

// Changing a team is the workspace's managers' alone.
const TEAM_MANAGERS: readonly string[] = MANAGEMENT_ROLES["team.manage"] ?? [];

async function actorManagesTeams(
  tx: Database,
  actor: TeamActor,
  others: readonly string[] = [],
) {
  const people = await lockPeople(tx, actor.workspaceId, [
    actor.userId,
    ...others,
  ]);
  const me = people.find((p) => p.userId === actor.userId);
  return me?.live === true && TEAM_MANAGERS.includes(me.role) ? people : null;
}

async function lockLiveTeam(tx: Database, workspaceId: string, teamId: string) {
  if (!UUID.test(teamId)) return null;
  const [row] = await tx
    .select()
    .from(memberTeams)
    .where(
      and(
        eq(memberTeams.workspaceId, workspaceId),
        eq(memberTeams.id, teamId.toLowerCase()),
        isNull(memberTeams.archivedAt),
      ),
    )
    .for("update");
  return row ?? null;
}

// No row, or a row with neither part, is no limit (budgetLimitOf).
const NO_BUDGET_LIMIT: BudgetLimit = { costUsd: null, tokens: null };

// A live team's limit and its account this month, in the caller's snapshot.
async function teamBudgetIn(tx: Database, workspaceId: string, teamId: string) {
  const owner = { kind: "team" as const, teamId };
  const read = (await budgetLimitRowOf(tx, workspaceId, owner)) ?? {
    limit: NO_BUDGET_LIMIT,
    revision: null,
  };
  const usage = await budgetUsageOf(
    tx,
    workspaceId,
    owner,
    read.limit,
    usageEstimated,
  );
  return { ...read, usage };
}

// An archive races agents being given the team; past this many restarts it
// answers conflict and the caller asks again.
const ARCHIVE_ATTEMPTS = 3;

type Listing = { usage: string[]; limits: string[] };

// The agents that list the team (agent_usage_targets) and those with a caller
// limit rule for it (agent_caller_limits), each in agent id order.
async function readListing(tx: Database, teamId: string): Promise<Listing> {
  const usage = await tx
    .select({ agentId: agentUsageTargets.agentId })
    .from(agentUsageTargets)
    .where(eq(agentUsageTargets.teamId, teamId))
    .orderBy(asc(agentUsageTargets.agentId));
  const limits = await tx
    .select({ agentId: agentCallerLimits.agentId })
    .from(agentCallerLimits)
    .where(eq(agentCallerLimits.teamId, teamId))
    .orderBy(asc(agentCallerLimits.agentId));
  return {
    usage: usage.map((row) => row.agentId),
    limits: limits.map((row) => row.agentId),
  };
}

/**
 * The agents that list `teamId` or hold a rule for it, their agent_usage
 * rows locked in id order. Called before the team row is locked.
 */
async function lockUsageListing(
  tx: Database,
  teamId: string,
): Promise<Listing> {
  if (!UUID.test(teamId)) return { usage: [], limits: [] };
  const listing = await readListing(tx, teamId.toLowerCase());
  const ids = [...new Set([...listing.usage, ...listing.limits])].sort();
  if (ids.length > 0) {
    await tx
      .select({ id: agentUsage.agentId })
      .from(agentUsage)
      .where(inArray(agentUsage.agentId, ids))
      .orderBy(asc(agentUsage.agentId))
      .for("update");
  }
  return listing;
}

/** With the team locked: still the same agents list it. */
async function sameListing(
  tx: Database,
  teamId: string,
  locked: Listing,
): Promise<boolean> {
  const now = await readListing(tx, teamId);
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id, index) => id === b[index]);
  return same(now.usage, locked.usage) && same(now.limits, locked.limits);
}

async function teamOf(
  db: Database,
  row: typeof memberTeams.$inferSelect,
): Promise<Team> {
  // The active people only, as list() counts them.
  const [counted] = await db
    .select({ n: count() })
    .from(memberTeamMembers)
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, memberTeamMembers.workspaceId),
        eq(memberships.userId, memberTeamMembers.userId),
      ),
    )
    .innerJoin(users, eq(users.id, memberTeamMembers.userId))
    .where(
      and(
        eq(memberTeamMembers.teamId, row.id),
        isNull(memberTeamMembers.removedAt),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    );
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    revision: row.revision,
    memberCount: counted?.n ?? 0,
    managingSlackChannelId: row.managingSlackChannelId,
  };
}

// Two renames racing to one free name: the live-name index refuses the
// second. Any other unique violation (a reused receipt id) is not a name clash.
function isLiveNameTaken(error: unknown): boolean {
  return (
    findPgError(error, "23505")?.constraint === "member_teams_live_name_uniq"
  );
}

async function bumpRevision(tx: Database, teamId: string) {
  await tx
    .update(memberTeams)
    .set({ revision: sql`${memberTeams.revision} + 1` })
    .where(eq(memberTeams.id, teamId));
}

export function createPostgresTeamStore(db: Database): TeamStore {
  return {
    async create(input) {
      const { actor } = input;
      try {
        return await db.transaction(async (tx) => {
          if (!(await actorManagesTeams(tx, actor))) {
            return { outcome: "actor_inactive" as const };
          }
          const [row] = await tx
            .insert(memberTeams)
            .values({
              id: input.teamId,
              workspaceId: actor.workspaceId,
              name: input.name,
              createdBy: actor.userId,
            })
            .onConflictDoNothing()
            .returning();
          if (!row) return { outcome: "name_taken" as const };
          await writeSucceededReceipt(tx, actor.principal, {
            id: input.receiptId,
            operation: "create_team",
            resource: { kind: "team", id: row.id },
            workspaceId: actor.workspaceId,
            result: { name: row.name },
          });
          return { outcome: "created" as const, team: await teamOf(tx, row) };
        });
      } catch (error) {
        if (isLiveNameTaken(error)) return { outcome: "name_taken" };
        throw error;
      }
    },

    async rename(input) {
      const { actor } = input;
      try {
        return await db.transaction(async (tx) => {
          if (!(await actorManagesTeams(tx, actor))) {
            return { outcome: "actor_inactive" as const };
          }
          const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
          if (!team) return { outcome: "not_found" as const };
          if (team.name === input.name) {
            return {
              outcome: "unchanged" as const,
              team: await teamOf(tx, team),
            };
          }
          const [taken] = await tx
            .select({ id: memberTeams.id })
            .from(memberTeams)
            .where(
              and(
                eq(memberTeams.workspaceId, actor.workspaceId),
                eq(memberTeams.name, input.name),
                isNull(memberTeams.archivedAt),
              ),
            );
          if (taken) return { outcome: "name_taken" as const };
          const [row] = await tx
            .update(memberTeams)
            .set({
              name: input.name,
              revision: sql`${memberTeams.revision} + 1`,
            })
            .where(eq(memberTeams.id, team.id))
            .returning();
          if (!row) throw new Error(`team ${team.id} vanished under its lock`);
          await writeSucceededReceipt(tx, actor.principal, {
            id: input.receiptId,
            operation: "rename_team",
            resource: { kind: "team", id: team.id },
            workspaceId: actor.workspaceId,
            result: { from: team.name, to: row.name },
          });
          return { outcome: "renamed" as const, team: await teamOf(tx, row) };
        });
      } catch (error) {
        if (isLiveNameTaken(error)) return { outcome: "name_taken" };
        throw error;
      }
    },

    async setManagingChannel(input) {
      const { actor } = input;
      return db.transaction(async (tx) => {
        const people = await lockPeople(tx, actor.workspaceId, [actor.userId]);
        const me = people.find((p) => p.userId === actor.userId);
        if (me?.live !== true) return { outcome: "actor_inactive" as const };
        const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
        if (!team) return { outcome: "not_found" as const };
        // The managers change any team; anyone else only the team they are in.
        if (!TEAM_MANAGERS.includes(me.role)) {
          const [inTeam] = await tx
            .select({ one: sql`1` })
            .from(memberTeamMembers)
            .where(
              and(
                eq(memberTeamMembers.teamId, team.id),
                eq(memberTeamMembers.userId, actor.userId),
                isNull(memberTeamMembers.removedAt),
              ),
            );
          if (!inTeam) return { outcome: "actor_inactive" as const };
        }
        if (team.managingSlackChannelId === input.channelId) {
          return {
            outcome: "unchanged" as const,
            team: await teamOf(tx, team),
          };
        }
        const [row] = await tx
          .update(memberTeams)
          .set({
            managingSlackChannelId: input.channelId,
            revision: sql`${memberTeams.revision} + 1`,
          })
          .where(eq(memberTeams.id, team.id))
          .returning();
        if (!row) throw new Error(`team ${team.id} vanished under its lock`);
        await writeSucceededReceipt(tx, actor.principal, {
          id: input.receiptId,
          operation: "set_team_managing_channel",
          resource: { kind: "team", id: team.id },
          workspaceId: actor.workspaceId,
          result: {
            from: team.managingSlackChannelId,
            to: row.managingSlackChannelId,
          },
        });
        return { outcome: "set" as const, team: await teamOf(tx, row) };
      });
    },

    async delete(input) {
      // The agents that list the team are known only once its row is locked,
      // yet their agent_usage rows come before the team in the lock order. So
      // an attempt names them, locks them, locks the team and reads again; a
      // change in between ends the attempt (nothing written, every lock
      // released) and the next one starts from the new list.
      const { actor } = input;
      for (let attempt = 0; attempt < ARCHIVE_ATTEMPTS; attempt++) {
        const result = await db.transaction(async (tx) => {
          if (!(await actorManagesTeams(tx, actor))) {
            return { outcome: "actor_inactive" as const };
          }
          const listing = await lockUsageListing(tx, input.teamId);
          const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
          if (!team) return { outcome: "not_found" as const };
          if (!(await sameListing(tx, team.id, listing))) {
            return { outcome: "restart" as const };
          }
          // Not locked: naming a managing team share-locks this team row, so a
          // naming in flight committed before the lock above or reads the
          // archive after it.
          const managed = await tx
            .select({ id: agents.id })
            .from(agents)
            .where(
              and(
                eq(agents.managingTeamId, team.id),
                ne(agents.status, "archived"),
              ),
            )
            .orderBy(asc(agents.id));
          if (managed.length > 0) {
            return {
              outcome: "manages_agents" as const,
              agentIds: managed.map((row) => row.id),
            };
          }
          // The authority a team lent ends with it; the member rows stay as
          // history behind an archived team that no decision reads.
          const dropped = await tx
            .delete(agentAdminTeams)
            .where(eq(agentAdminTeams.teamId, team.id))
            .returning({ agentId: agentAdminTeams.agentId });
          // The agents' usage lists lose the team; their revisions move so an
          // If-Match read before the archive no longer matches.
          if (listing.usage.length > 0) {
            await tx
              .delete(agentUsageTargets)
              .where(eq(agentUsageTargets.teamId, team.id));
            await tx
              .update(agentUsage)
              .set({
                revision: sql`${agentUsage.revision} + 1`,
                updatedAt: DB_NOW,
              })
              .where(inArray(agentUsage.agentId, listing.usage));
          }
          // Likewise the rules for the team, and the revision their edits
          // are matched against; an agent with no rule for it keeps its own.
          if (listing.limits.length > 0) {
            await tx
              .delete(agentCallerLimits)
              .where(eq(agentCallerLimits.teamId, team.id));
            await tx
              .update(agentUsage)
              .set({
                limitsRevision: sql`${agentUsage.limitsRevision} + 1`,
                updatedAt: DB_NOW,
              })
              .where(inArray(agentUsage.agentId, listing.limits));
          }
          await tx
            .update(memberTeams)
            .set({
              archivedAt: sql`now()`,
              revision: sql`${memberTeams.revision} + 1`,
            })
            .where(eq(memberTeams.id, team.id));
          await writeSucceededReceipt(tx, actor.principal, {
            id: input.receiptId,
            operation: "delete_team",
            resource: { kind: "team", id: team.id },
            workspaceId: actor.workspaceId,
            result: {
              name: team.name,
              agent_ids: dropped.map((row) => row.agentId),
              usage_agent_ids: listing.usage,
              limits_agent_ids: listing.limits,
            },
          });
          return { outcome: "deleted" as const };
        });
        if (result.outcome !== "restart") return result;
      }
      return { outcome: "conflict" };
    },

    addMember(input) {
      return changeMember(db, input, true);
    },

    // The trigger refuses only what the store's own count missed.
    removeMember(input) {
      return changeMember(db, input, false).catch((error: unknown) => {
        const agentIds = emptiedByTrigger(error);
        if (agentIds) {
          return { outcome: "managing_team_emptied" as const, agentIds };
        }
        throw error;
      });
    },

    setMemberRole(input) {
      const { actor } = input;
      if (!UUID.test(input.userId))
        return Promise.resolve({ outcome: "not_found" });
      const userId = input.userId.toLowerCase();
      return db.transaction(async (tx) => {
        const people = await actorManagesTeams(tx, actor, [userId]);
        if (!people) return { outcome: "actor_inactive" };
        const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
        if (!team) return { outcome: "not_found" };
        const [current] = await tx
          .select({ id: memberTeamMembers.id, role: memberTeamMembers.role })
          .from(memberTeamMembers)
          .where(
            and(
              eq(memberTeamMembers.teamId, team.id),
              eq(memberTeamMembers.userId, userId),
              isNull(memberTeamMembers.removedAt),
            ),
          )
          .for("update");
        if (!current) return { outcome: "not_found" };
        if (!people.some((p) => p.userId === userId && p.live)) {
          return { outcome: "member_disabled" };
        }
        if (current.role === input.role) {
          return { outcome: "unchanged", team: await teamOf(tx, team) };
        }
        await tx
          .update(memberTeamMembers)
          .set({ role: input.role })
          .where(eq(memberTeamMembers.id, current.id));
        await bumpRevision(tx, team.id);
        await insertPrincipalReceipt(tx, actor.principal, {
          id: input.receiptId,
          ownerId: actor.principal.ownerId,
          actor: receiptActorOf(actor.principal),
          operation: "set_team_member_role",
          targetRef: { user_id: userId, workspace_id: actor.workspaceId },
          status: "succeeded",
          result: {
            team_id: team.id,
            team_name: team.name,
            from: current.role,
            to: input.role,
          },
        });
        const [after] = await tx
          .select()
          .from(memberTeams)
          .where(eq(memberTeams.id, team.id));
        if (!after) throw new Error(`team ${team.id} vanished under its lock`);
        return { outcome: "changed", team: await teamOf(tx, after) };
      });
    },

    async list(workspaceId, query) {
      const cursor = query.cursor ? decodeTeamCursor(query.cursor) : null;
      if (!UUID.test(workspaceId)) return { items: [], nextCursor: null };
      // Inside a select list drizzle renders a column without its table, so a
      // bare "id" here would bind to member_team_members.id.
      const outerTeamId = sql`${memberTeams}.${sql.identifier(memberTeams.id.name)}`;
      // A disabled member belongs to nothing, so is not counted either; the
      // aliases keep the three tables' columns apart for the same reason.
      const rows = await db
        .select({
          team: memberTeams,
          memberCount: sql<number>`(
            SELECT count(*)::int FROM ${memberTeamMembers} AS m
            JOIN ${memberships} AS ms
              ON ms.workspace_id = m.workspace_id AND ms.user_id = m.user_id
            JOIN ${users} AS u ON u.id = m.user_id
            WHERE m.team_id = ${outerTeamId}
              AND m.removed_at IS NULL
              AND ms.disabled_at IS NULL
              AND u.disabled_at IS NULL
          )`,
          // The active leads, earliest added first: one subquery for every
          // team of the page, not a read for each.
          leads: sql<TeamLead[]>`(
            SELECT coalesce(json_agg(json_build_object(
                'userId', l.user_id, 'displayName', lu.display_name)
              ORDER BY l.added_at, l.user_id), '[]'::json)
            FROM ${memberTeamMembers} AS l
            JOIN ${memberships} AS lms
              ON lms.workspace_id = l.workspace_id AND lms.user_id = l.user_id
            JOIN ${users} AS lu ON lu.id = l.user_id
            WHERE l.team_id = ${outerTeamId}
              AND l.role = 'lead'
              AND l.removed_at IS NULL
              AND lms.disabled_at IS NULL
              AND lu.disabled_at IS NULL
          )`,
        })
        .from(memberTeams)
        .where(
          and(
            eq(memberTeams.workspaceId, workspaceId),
            isNull(memberTeams.archivedAt),
            query.q === undefined
              ? undefined
              : sql`${memberTeams.name} ILIKE ${containsPattern(query.q)}`,
            after(cursor),
          ),
        )
        .orderBy(asc(memberTeams.name), asc(memberTeams.id))
        .limit(query.limit + 1);
      return pageOf(
        rows.map(({ team, memberCount, leads }) => ({
          id: team.id,
          workspaceId: team.workspaceId,
          name: team.name,
          createdBy: team.createdBy,
          createdAt: team.createdAt,
          revision: team.revision,
          memberCount,
          managingSlackChannelId: team.managingSlackChannelId,
          leads,
        })),
        query.limit,
      );
    },

    async listJoined(workspaceId, userId, query) {
      const cursor = query.cursor ? decodeTeamCursor(query.cursor) : null;
      if (!UUID.test(workspaceId) || !UUID.test(userId)) {
        return { items: [], nextCursor: null };
      }
      const rows = await joinedTeams(db, workspaceId, userId, after(cursor))
        .orderBy(asc(memberTeams.name), asc(memberTeams.id))
        .limit(query.limit + 1);
      return pageOf(rows, query.limit);
    },

    async isMember(workspaceId, teamId, userId) {
      if (!UUID.test(workspaceId) || !UUID.test(teamId) || !UUID.test(userId))
        return false;
      const rows = await joinedTeams(
        db,
        workspaceId,
        userId,
        eq(memberTeams.id, teamId.toLowerCase()),
      ).limit(1);
      return rows.length > 0;
    },

    async getBudgetLimit(workspaceId, teamId) {
      if (!UUID.test(workspaceId) || !UUID.test(teamId)) return null;
      // One snapshot, so the stop is judged on the limit shown beside it.
      return db.transaction(
        async (tx) => {
          const [team] = await tx
            .select({ id: memberTeams.id })
            .from(memberTeams)
            .where(
              and(
                eq(memberTeams.workspaceId, workspaceId),
                eq(memberTeams.id, teamId.toLowerCase()),
                isNull(memberTeams.archivedAt),
              ),
            );
          return team ? teamBudgetIn(tx, workspaceId, team.id) : null;
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async listBudgets(workspaceId, query) {
      const cursor = query.cursor ? decodeTeamCursor(query.cursor) : null;
      if (!UUID.test(workspaceId)) return { items: [], nextCursor: null };
      // One snapshot for the page, so every team is read at the same moment.
      return db.transaction(
        async (tx) => {
          const rows = await tx
            .select({ id: memberTeams.id, name: memberTeams.name })
            .from(memberTeams)
            .where(
              and(
                eq(memberTeams.workspaceId, workspaceId),
                isNull(memberTeams.archivedAt),
                after(cursor),
              ),
            )
            .orderBy(asc(memberTeams.name), asc(memberTeams.id))
            .limit(query.limit + 1);
          const page = pageOf(rows, query.limit);
          const items = [];
          for (const team of page.items) {
            const read = await teamBudgetIn(tx, workspaceId, team.id);
            const days = await budgetDaysOf(
              tx,
              workspaceId,
              { kind: "team", teamId: team.id },
              read.usage.periodStart,
            );
            items.push({ ...team, ...read, days });
          }
          return { items, nextCursor: page.nextCursor };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },

    async setBudgetLimit(input) {
      const { actor } = input;
      return db.transaction(async (tx) => {
        if (!(await actorManagesTeams(tx, actor))) {
          return { outcome: "actor_inactive" as const };
        }
        const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
        if (!team) return { outcome: "not_found" as const };
        const target = { kind: "team" as const, teamId: team.id };
        // The team row's lock above serializes this read with other writes.
        const row = await budgetLimitRowOf(tx, actor.workspaceId, target);
        if (
          input.expectedRevision !== undefined &&
          input.expectedRevision !== (row?.revision ?? null)
        ) {
          return { outcome: "revision_conflict" as const };
        }
        const before = row?.limit ?? NO_BUDGET_LIMIT;
        const { costUsd, tokens } = input.limit;
        const limit: BudgetLimit = {
          costUsd: costUsd === null ? null : toStoredCost(costUsd),
          tokens,
        };
        if (
          before.costUsd === limit.costUsd &&
          before.tokens === limit.tokens
        ) {
          return {
            outcome: "unchanged" as const,
            limit,
            revision: row?.revision ?? null,
          };
        }
        const unset = limit.costUsd === null && limit.tokens === null;
        await saveBudgetLimit(
          tx,
          actor.workspaceId,
          target,
          unset ? null : limit,
        );
        await writeSucceededReceipt(tx, actor.principal, {
          id: input.receiptId,
          operation: "set_team_budget_limit",
          resource: { kind: "team", id: team.id },
          workspaceId: actor.workspaceId,
          result: {
            from: { cost_usd: before.costUsd, tokens: before.tokens },
            to: { cost_usd: limit.costUsd, tokens: limit.tokens },
          },
        });
        const after = await budgetLimitRowOf(tx, actor.workspaceId, target);
        return {
          outcome: "set" as const,
          limit,
          revision: after?.revision ?? null,
        };
      });
    },

    async get(workspaceId, teamId) {
      if (!UUID.test(workspaceId) || !UUID.test(teamId)) return null;
      // One snapshot, so the revision, the count and the members agree.
      return db.transaction(
        async (tx) => {
          const [row] = await tx
            .select()
            .from(memberTeams)
            .where(
              and(
                eq(memberTeams.workspaceId, workspaceId),
                eq(memberTeams.id, teamId.toLowerCase()),
                isNull(memberTeams.archivedAt),
              ),
            );
          if (!row) return null;
          const rows = await tx
            .select({
              userId: memberTeamMembers.userId,
              email: users.email,
              displayName: users.displayName,
              role: sql<TeamMemberRole>`${memberTeamMembers.role}`,
              addedBy: memberTeamMembers.addedBy,
              addedAt: memberTeamMembers.addedAt,
              membershipDisabledAt: memberships.disabledAt,
              accountDisabledAt: users.disabledAt,
            })
            .from(memberTeamMembers)
            .innerJoin(users, eq(users.id, memberTeamMembers.userId))
            .leftJoin(
              memberships,
              and(
                eq(memberships.workspaceId, workspaceId),
                eq(memberships.userId, memberTeamMembers.userId),
              ),
            )
            .where(
              and(
                eq(memberTeamMembers.teamId, row.id),
                isNull(memberTeamMembers.removedAt),
              ),
            )
            .orderBy(
              asc(memberTeamMembers.addedAt),
              asc(memberTeamMembers.userId),
            );
          // Off in the workspace or suspended account-wide: either way the
          // row is inactive, as the member list reads it.
          const members: TeamMember[] = rows.map(
            ({ membershipDisabledAt, accountDisabledAt, ...member }) => ({
              ...member,
              disabledAt: membershipDisabledAt ?? accountDisabledAt,
            }),
          );
          return { ...(await teamOf(tx, row)), members };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
    },
  };
}

async function changeMember(
  db: Database,
  input: Parameters<TeamStore["addMember"]>[0],
  add: boolean,
): Promise<TeamMembershipResult> {
  const { actor } = input;
  if (!UUID.test(input.userId)) {
    return { outcome: add ? "not_member" : "not_found" };
  }
  const userId = input.userId.toLowerCase();
  return db.transaction(async (tx) => {
    const people = await actorManagesTeams(tx, actor, [userId]);
    if (!people) return { outcome: "actor_inactive" };
    const team = await lockLiveTeam(tx, actor.workspaceId, input.teamId);
    if (!team) return { outcome: "not_found" };
    const [current] = await tx
      .select({ id: memberTeamMembers.id })
      .from(memberTeamMembers)
      .where(
        and(
          eq(memberTeamMembers.teamId, team.id),
          eq(memberTeamMembers.userId, userId),
          isNull(memberTeamMembers.removedAt),
        ),
      )
      .for("update");
    if (add) {
      if (current) {
        return { outcome: "unchanged", team: await teamOf(tx, team) };
      }
      // A disabled member stays out: they would hold nothing through the
      // team, and adding them would read as if they did.
      if (!people.some((p) => p.userId === userId && p.live)) {
        return { outcome: "not_member" };
      }
      await tx.insert(memberTeamMembers).values({
        id: crypto.randomUUID(),
        workspaceId: actor.workspaceId,
        teamId: team.id,
        userId,
        addedBy: actor.userId,
      });
    } else {
      if (!current) {
        return { outcome: "unchanged", team: await teamOf(tx, team) };
      }
      // A disabled member's row stays as it was until they are reactivated.
      if (!people.some((p) => p.userId === userId && p.live)) {
        return { outcome: "member_disabled" };
      }
      // The team row is locked above, as the rule's trigger locks it.
      const agentIds = await agentsLeftEmpty(
        tx,
        actor.workspaceId,
        [team.id],
        userId,
      );
      if (agentIds.length > 0) {
        return { outcome: "managing_team_emptied", agentIds };
      }
      await tx
        .update(memberTeamMembers)
        .set({ removedAt: sql`now()` })
        .where(eq(memberTeamMembers.id, current.id));
    }
    await bumpRevision(tx, team.id);
    // Written on the person, not the team: their receipt list is where they
    // learn which team they were put in or taken out of.
    await insertPrincipalReceipt(tx, actor.principal, {
      id: input.receiptId,
      ownerId: actor.principal.ownerId,
      actor: receiptActorOf(actor.principal),
      operation: add ? "add_team_member" : "remove_team_member",
      targetRef: { user_id: userId, workspace_id: actor.workspaceId },
      status: "succeeded",
      result: { team_id: team.id, team_name: team.name },
    });
    const [after] = await tx
      .select()
      .from(memberTeams)
      .where(eq(memberTeams.id, team.id));
    if (!after) throw new Error(`team ${team.id} vanished under its lock`);
    return {
      outcome: add ? "added" : "removed",
      team: await teamOf(tx, after),
    };
  });
}
