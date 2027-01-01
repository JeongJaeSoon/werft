import { relationHolds, type TeamMemberRole } from "@werft-ai/contracts";
import type {
  Team,
  TeamActor,
  TeamLead,
  TeamMember,
  TeamMembershipResult,
  TeamPage,
  TeamStore,
} from "@werft-ai/platform";
import { needsOf, receiptActorOf, roleHolds } from "@werft-ai/platform";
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
  encodeNameCursor,
  type NameCursor,
} from "../cursors.ts";
import { DB_NOW } from "../db-clock.ts";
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
  workspaces,
} from "../schema.ts";
import { insertPrincipalReceipt } from "../sessions/index.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { memberTeamColumns } from "./live-columns.ts";
import {
  agentsLeftEmpty,
  emptiedByTrigger,
  hasOtherManager,
  hasOtherMember,
  leftWithoutManager,
} from "./managing-team-keep-one.ts";
import { memberCandidates } from "./member-candidates.ts";
import { lockPeople } from "./people-locks.ts";
import {
  lockPermissionRevision,
  notifyPermissionChange,
  teamHasAssignment,
} from "./permission-store.ts";
import { teamRelationOf } from "./relations.ts";
import { shownEmail, shownName } from "./user-names.ts";

// Teams. Lock order, everywhere here: the people involved (users, then
// memberships, in user_id order), the team, then team member rows — the order
// the rest of the identity writes take.

// Team lists page by (name, id), so a team renamed mid-walk can show again
// or not at all; the rest show exactly once.
const after = (cursor: NameCursor | null) =>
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
        ? encodeNameCursor({ name: last.name, id: last.id })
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

/** Making and deleting teams is for those who manage them all. */
async function actorManagesTeams(tx: Database, actor: TeamActor) {
  const [me] = await lockPeople(tx, actor.workspaceId, [actor.userId]);
  return me?.live === true && roleHolds(me.role, "team.manage");
}

/**
 * The team, locked, for a change of it by one whom `action` names: by their
 * role in the workspace, or by who they are to the team, read under its lock.
 * Someone neither names learns nothing of whether there is such a team.
 */
async function lockTeamToChange(
  tx: Database,
  actor: TeamActor,
  teamId: string,
  action: "team.members.manage" | "team.channel.manage",
  { others = [], adding = false }: { others?: string[]; adding?: boolean } = {},
) {
  const people = await lockPeople(tx, actor.workspaceId, [
    actor.userId,
    ...others,
  ]);
  const me = people.find((p) => p.userId === actor.userId);
  if (!me?.live) return { outcome: "actor_inactive" as const };
  if (adding) {
    await lockPermissionRevision(tx, actor.workspaceId, "no key update");
  }
  const team = await lockLiveTeam(tx, actor.workspaceId, teamId);
  const byRole = roleHolds(me.role, action);
  if (!byRole) {
    const needed = needsOf(action)?.team;
    const held =
      team === null
        ? null
        : await teamRelationOf(tx, actor.workspaceId, team.id, actor.userId);
    if (needed === undefined || !relationHolds("team", held, needed)) {
      return { outcome: "actor_inactive" as const };
    }
  }
  return team === null
    ? { outcome: "not_found" as const }
    : { outcome: "locked" as const, team, people, byRole };
}

async function lockLiveTeam(tx: Database, workspaceId: string, teamId: string) {
  if (!UUID.test(teamId)) return null;
  const [row] = await tx
    .select(memberTeamColumns)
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
  row: Pick<typeof memberTeams.$inferSelect, keyof typeof memberTeamColumns>,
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
            .returning(memberTeamColumns);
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
          const locked = await lockTeamToChange(
            tx,
            actor,
            input.teamId,
            "team.members.manage",
          );
          if (locked.outcome !== "locked") return locked;
          const { team } = locked;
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
            .returning(memberTeamColumns);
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
        const locked = await lockTeamToChange(
          tx,
          actor,
          input.teamId,
          "team.channel.manage",
        );
        if (locked.outcome !== "locked") return locked;
        const { team } = locked;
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
          .returning(memberTeamColumns);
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
          await notifyPermissionChange(tx, actor.workspaceId);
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
        if (leftWithoutManager(error)) {
          return { outcome: "last_team_manager" as const };
        }
        throw error;
      });
    },

    setMemberRole(input) {
      const { actor } = input;
      if (!UUID.test(input.userId))
        return Promise.resolve({ outcome: "not_found" });
      const userId = input.userId.toLowerCase();
      return db
        .transaction(async (tx): Promise<TeamMembershipResult> => {
          const locked = await lockTeamToChange(
            tx,
            actor,
            input.teamId,
            "team.members.manage",
            { others: [userId] },
          );
          if (locked.outcome !== "locked") return locked;
          const { team, people } = locked;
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
          // Of the team's managers, one stays, as the rule's trigger has it.
          if (
            input.role !== "manager" &&
            !(await hasOtherManager(tx, team.id, userId))
          ) {
            return { outcome: "last_team_manager" };
          }
          await tx
            .update(memberTeamMembers)
            .set({ role: input.role })
            .where(eq(memberTeamMembers.id, current.id));
          await bumpRevision(tx, team.id);
          await notifyPermissionChange(tx, actor.workspaceId);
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
            .select(memberTeamColumns)
            .from(memberTeams)
            .where(eq(memberTeams.id, team.id));
          if (!after)
            throw new Error(`team ${team.id} vanished under its lock`);
          return { outcome: "changed", team: await teamOf(tx, after) };
        })
        .catch((error: unknown) => {
          if (leftWithoutManager(error)) {
            return { outcome: "last_team_manager" };
          }
          throw error;
        });
    },

    async list(workspaceId, query) {
      const cursor = query.cursor ? decodeTeamCursor(query.cursor) : null;
      if (!UUID.test(workspaceId)) {
        return { items: [], nextCursor: null, total: 0 };
      }
      const matching = and(
        eq(memberTeams.workspaceId, workspaceId),
        isNull(memberTeams.archivedAt),
        query.q === undefined
          ? undefined
          : sql`${memberTeams.name} ILIKE ${containsPattern(query.q)}`,
      );
      // Inside a select list drizzle renders a column without its table, so a
      // bare "id" here would bind to member_team_members.id.
      const outerTeamId = sql`${memberTeams}.${sql.identifier(memberTeams.id.name)}`;
      // A disabled member belongs to nothing, so is not counted either; the
      // aliases keep the three tables' columns apart for the same reason.
      const rows = await db
        .select({
          team: memberTeamColumns,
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
          // The active managers, earliest added first: one subquery for every
          // team of the page, not a read for each.
          managers: sql<TeamLead[]>`(
            SELECT coalesce(json_agg(json_build_object(
                'userId', l.user_id, 'displayName', ${shownName({ displayName: sql`lu.display_name`, email: sql`lu.email`, formerEmail: sql`lu.former_email` })})
              ORDER BY l.added_at, l.user_id), '[]'::json)
            FROM ${memberTeamMembers} AS l
            JOIN ${memberships} AS lms
              ON lms.workspace_id = l.workspace_id AND lms.user_id = l.user_id
            JOIN ${users} AS lu ON lu.id = l.user_id
            WHERE l.team_id = ${outerTeamId}
              AND l.role = 'manager'
              AND l.removed_at IS NULL
              AND lms.disabled_at IS NULL
              AND lu.disabled_at IS NULL
          )`,
        })
        .from(memberTeams)
        .where(and(matching, after(cursor)))
        .orderBy(asc(memberTeams.name), asc(memberTeams.id))
        .limit(query.limit + 1);
      return {
        ...pageOf(
          rows.map(({ team, memberCount, managers }) => ({
            id: team.id,
            workspaceId: team.workspaceId,
            name: team.name,
            createdBy: team.createdBy,
            createdAt: team.createdAt,
            revision: team.revision,
            memberCount,
            managingSlackChannelId: team.managingSlackChannelId,
            managers,
          })),
          query.limit,
        ),
        total: await db.$count(memberTeams, matching),
      };
    },

    async memberCandidates(workspaceId, teamId, query) {
      if (!UUID.test(workspaceId) || !UUID.test(teamId)) return null;
      const id = teamId.toLowerCase();
      const [team] = await db
        .select({ id: memberTeams.id })
        .from(memberTeams)
        .where(
          and(
            eq(memberTeams.workspaceId, workspaceId),
            eq(memberTeams.id, id),
            isNull(memberTeams.archivedAt),
          ),
        );
      if (!team) return null;
      const already = db
        .select({ id: memberTeamMembers.userId })
        .from(memberTeamMembers)
        .where(
          and(
            eq(memberTeamMembers.teamId, id),
            isNull(memberTeamMembers.removedAt),
          ),
        );
      return memberCandidates(
        db,
        workspaceId,
        query,
        inArray(memberships.userId, already),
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

    async workspaceAdmins(workspaceId) {
      return db
        .select({
          displayName: shownName(users),
          primaryOwner: sql<boolean>`coalesce(${workspaces.primaryOwnerUserId} = ${users.id}, false)`,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .where(
          and(
            eq(memberships.workspaceId, workspaceId),
            eq(memberships.role, "owner"),
            isNull(memberships.disabledAt),
            isNull(users.disabledAt),
          ),
        )
        .orderBy(asc(users.displayName), asc(users.id));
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

    async get(workspaceId, teamId) {
      if (!UUID.test(workspaceId) || !UUID.test(teamId)) return null;
      // One snapshot, so the revision, the count and the members agree.
      return db.transaction(
        async (tx) => {
          const [row] = await tx
            .select(memberTeamColumns)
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
              email: shownEmail(users),
              displayName: shownName(users),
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
          return {
            ...(await teamOf(tx, row)),
            members,
            hasAssignment: await teamHasAssignment(tx, workspaceId, row.id),
          };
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
  const { actor, role: asked = "member" } = input;
  let role: TeamMemberRole = asked;
  if (!UUID.test(input.userId)) {
    return { outcome: add ? "not_member" : "not_found" };
  }
  const userId = input.userId.toLowerCase();
  return db.transaction(async (tx) => {
    const locked = await lockTeamToChange(
      tx,
      actor,
      input.teamId,
      "team.members.manage",
      { others: [userId], adding: add },
    );
    if (locked.outcome !== "locked") return locked;
    const { team, people, byRole } = locked;
    // Its people are who the assignment reaches, so they are the owners' to
    // choose, as the assignment is. A save that names the team share-locks
    // its row, so the answer holds until this commits.
    if (!byRole && (await teamHasAssignment(tx, actor.workspaceId, team.id))) {
      return { outcome: "team_has_assignment" };
    }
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
    if (add) {
      if (current) {
        return { outcome: "unchanged", team: await teamOf(tx, team) };
      }
      // A disabled member stays out: they would hold nothing through the
      // team, and adding them would read as if they did.
      if (!people.some((p) => p.userId === userId && p.live)) {
        return { outcome: "not_member" };
      }
      // Whoever comes to a team nobody manages manages it.
      role = (await hasOtherManager(tx, team.id)) ? asked : "manager";
      await tx.insert(memberTeamMembers).values({
        id: crypto.randomUUID(),
        workspaceId: actor.workspaceId,
        teamId: team.id,
        userId,
        role,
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
      // Its last manager goes only with everyone else gone already.
      if (
        current.role === "manager" &&
        !(await hasOtherManager(tx, team.id, userId)) &&
        (await hasOtherMember(tx, team.id, userId))
      ) {
        return { outcome: "last_team_manager" };
      }
      await tx
        .update(memberTeamMembers)
        .set({ removedAt: sql`now()` })
        .where(eq(memberTeamMembers.id, current.id));
    }
    await bumpRevision(tx, team.id);
    await notifyPermissionChange(tx, actor.workspaceId);
    // Written on the person, not the team: their receipt list is where they
    // learn which team they were put in or taken out of.
    await insertPrincipalReceipt(tx, actor.principal, {
      id: input.receiptId,
      ownerId: actor.principal.ownerId,
      actor: receiptActorOf(actor.principal),
      operation: add ? "add_team_member" : "remove_team_member",
      targetRef: { user_id: userId, workspace_id: actor.workspaceId },
      status: "succeeded",
      result: { team_id: team.id, team_name: team.name, ...(add && { role }) },
    });
    const [after] = await tx
      .select(memberTeamColumns)
      .from(memberTeams)
      .where(eq(memberTeams.id, team.id));
    if (!after) throw new Error(`team ${team.id} vanished under its lock`);
    return {
      outcome: add ? "added" : "removed",
      team: await teamOf(tx, after),
    };
  });
}
