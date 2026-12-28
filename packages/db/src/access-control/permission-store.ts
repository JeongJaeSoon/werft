import {
  type AuthorizationAction,
  type PermissionPolicy,
  type PermissionPolicySnapshot,
  type ReplaceWorkspacePermissionsRequest,
  workspaceRoleSchema,
} from "@werft-ai/contracts";
import {
  emptyPermissionPolicy,
  type PermissionStore,
  permissionEffect,
  permissionSources,
  previewPermissionPolicy,
  requirePermissionRevision,
  roleHolds,
  SessionServiceError,
  storedPermissionPolicy,
  validatePermissionPolicy,
} from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import { notifyAfterCommit } from "../commit-notices.ts";
import type { Database } from "../queries.ts";
import {
  memberships,
  memberTeamMembers,
  memberTeams,
  workspacePermissionPolicies as policies,
  users,
  workspaces,
} from "../schema.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { lockPeople } from "./people-locks.ts";

/** Refresh only this workspace's open consoles, once the write commits. */
export function notifyPermissionChange(tx: Database, workspaceId: string) {
  return notifyAfterCommit(tx, "session_events", `permissions:${workspaceId}`);
}

// The first revision has no policy row. A new team membership can also
// introduce a denial. Serialize both writes with acceptance in this workspace.
export async function lockPermissionRevision(
  tx: Database,
  workspaceId: string,
  mode: "share" | "no key update",
) {
  const [held] = await tx
    .select({ primaryOwner: workspaces.primaryOwnerUserId })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for(mode);
  return held;
}

/** Recheck a write after any session lock, before locking an agent or team. */
export async function lockWritePermission(
  tx: Database,
  workspaceId: string | null | undefined,
  userId: string | null,
  action: AuthorizationAction,
) {
  if (!workspaceId || !userId) return true;
  await lockPermissionRevision(tx, workspaceId, "share");
  return (
    permissionEffect(
      action,
      await readPermissionSources(tx, workspaceId, userId),
    ) !== "deny"
  );
}

/**
 * The same for a session's start, which holds the workspace's row shared
 * whoever asks: a start by no person (a key, a bot, a routine) has no
 * permission to read, and still takes that row before its agent's.
 */
export async function lockStartPermission(
  tx: Database,
  workspaceId: string | null | undefined,
  userId: string | null,
) {
  if (workspaceId) await lockPermissionRevision(tx, workspaceId, "share");
  return lockWritePermission(tx, workspaceId, userId, "session.submit");
}

async function latest(
  db: Database,
  workspaceId: string,
): Promise<{
  current: PermissionPolicySnapshot;
  previous: PermissionPolicy | null;
}> {
  const [current, previous] = await db
    .select({ revision: policies.revision, policy: policies.policy })
    .from(policies)
    .where(eq(policies.workspaceId, workspaceId))
    .orderBy(desc(policies.revision))
    .limit(2);
  return {
    current: {
      revision: current?.revision ?? 0,
      policy: current
        ? validatePermissionPolicy(current.policy, workspaceId)
        : emptyPermissionPolicy(workspaceId),
    },
    previous: previous
      ? validatePermissionPolicy(previous.policy, workspaceId)
      : null,
  };
}

/**
 * Whether the policy names the team in an assignment. A write that depends on
 * a "no" holds the team's row for update, which `replace` below waits for.
 */
export async function teamHasAssignment(
  db: Database,
  workspaceId: string,
  teamId: string,
): Promise<boolean> {
  const { current } = await latest(db, workspaceId);
  return current.policy.assignments.some(
    ({ target }) => target.kind === "team" && target.id === teamId,
  );
}

function liveTeams(workspaceId: string) {
  return and(
    eq(memberTeams.workspaceId, workspaceId),
    isNull(memberTeams.archivedAt),
    eq(memberTeams.holdsUnassigned, false),
  );
}

/** Whom an assignment to the team of the outer query reaches now. */
function activePeople(db: Database) {
  return sql<string[]>`array(${db
    .select({ id: memberTeamMembers.userId })
    .from(memberTeamMembers)
    .innerJoin(users, eq(users.id, memberTeamMembers.userId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, memberTeamMembers.workspaceId),
        eq(memberships.userId, memberTeamMembers.userId),
      ),
    )
    .where(
      and(
        eq(memberTeamMembers.teamId, memberTeams.id),
        isNull(memberTeamMembers.removedAt),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .orderBy(asc(users.displayName), asc(users.id))})`;
}

/** The people changed since the reviewer read them, so the review is void. */
async function requireShownTeams(
  tx: Database,
  workspaceId: string,
  shown: NonNullable<ReplaceWorkspacePermissionsRequest["shown_teams"]>,
) {
  if (!shown.length) return;
  const now = await tx
    .select({ id: memberTeams.id, people: activePeople(tx) })
    .from(memberTeams)
    .where(
      and(
        liveTeams(workspaceId),
        inArray(
          memberTeams.id,
          shown.map((team) => team.team_id),
        ),
      ),
    );
  const people = new Map(now.map((team) => [team.id, new Set(team.people)]));
  for (const { team_id, member_ids } of shown) {
    const active = people.get(team_id);
    const seen = new Set(member_ids);
    if (active?.size !== seen.size || [...seen].some((id) => !active.has(id)))
      throw new SessionServiceError(
        "REVISION_CONFLICT",
        "The people of a team have changed. Review who is in it before saving.",
      );
  }
}

function teamsOf(db: Database, workspaceId: string, userId: string) {
  return db
    .select({ id: memberTeams.id })
    .from(memberTeams)
    .innerJoin(memberTeamMembers, eq(memberTeamMembers.teamId, memberTeams.id))
    .where(
      and(
        liveTeams(workspaceId),
        eq(memberTeamMembers.workspaceId, workspaceId),
        eq(memberTeamMembers.userId, userId),
        isNull(memberTeamMembers.removedAt),
      ),
    );
}

export async function readPermissionSources(
  db: Database,
  workspaceId: string,
  userId: string,
) {
  const [row] = await db
    .select({
      policy: policies.policy,
      teamIds: sql<string[]>`array(${teamsOf(db, workspaceId, userId)})`,
      primaryOwner: sql<boolean>`${workspaces.primaryOwnerUserId} is not distinct from ${users.id}`,
    })
    .from(policies)
    .innerJoin(workspaces, eq(workspaces.id, policies.workspaceId))
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, policies.workspaceId),
        eq(memberships.userId, userId),
      ),
    )
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(
      and(
        eq(policies.workspaceId, workspaceId),
        isNull(memberships.disabledAt),
        isNull(users.disabledAt),
      ),
    )
    .orderBy(desc(policies.revision))
    .limit(1);
  if (!row) return [];
  return permissionSources(
    validatePermissionPolicy(row.policy, workspaceId),
    userId,
    new Set(row.teamIds),
    row.primaryOwner,
  );
}

export function createPostgresPermissionStore(db: Database): PermissionStore {
  return {
    sources: (workspaceId, userId) =>
      readPermissionSources(db, workspaceId, userId),
    async teamIds(workspaceId, userId) {
      const teams = await teamsOf(db, workspaceId, userId);
      return new Set(teams.map((t) => t.id));
    },
    async directory(workspaceId) {
      const everyone = await db
        .select({
          id: users.id,
          name: users.displayName,
          email: users.email,
          role: memberships.role,
          primaryOwner: sql<boolean>`${workspaces.primaryOwnerUserId} = ${users.id}`,
          live: sql<boolean>`${memberships.disabledAt} is null and ${users.disabledAt} is null`,
        })
        .from(memberships)
        .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, workspaceId))
        .orderBy(asc(users.displayName), asc(users.id));
      const people = everyone.filter((person) => person.live);
      const teams = await db
        .select({
          id: memberTeams.id,
          name: memberTeams.name,
          member_ids: activePeople(db),
        })
        .from(memberTeams)
        .where(liveTeams(workspaceId))
        .orderBy(asc(memberTeams.name), asc(memberTeams.id));
      const { current, previous } = await latest(db, workspaceId);
      const assigned = (kind: "user" | "team") =>
        current.policy.assignments
          .filter(({ target }) => target.kind === kind)
          .map(({ target }) => target.id);
      const assignedUsers = new Set(assigned("user"));
      const archived = await db
        .select({ id: memberTeams.id, name: memberTeams.name })
        .from(memberTeams)
        .where(
          and(
            eq(memberTeams.workspaceId, workspaceId),
            isNotNull(memberTeams.archivedAt),
            inArray(memberTeams.id, assigned("team")),
          ),
        )
        .orderBy(asc(memberTeams.name), asc(memberTeams.id));
      return {
        ...current,
        previous,
        users: people.map(({ id, name, email, role, primaryOwner }) => ({
          id,
          name,
          email,
          ...(primaryOwner ? { primary_owner: true as const } : {}),
          role: workspaceRoleSchema.parse(role),
        })),
        teams,
        inactive_targets: [
          ...everyone
            .filter(({ id, live }) => !live && assignedUsers.has(id))
            .map(({ id, name, email }) => ({
              target: { kind: "user" as const, id },
              name,
              email,
            })),
          ...archived.map(({ id, name }) => ({
            target: { kind: "team" as const, id },
            name,
          })),
        ],
      };
    },
    replace(actor, next) {
      const { workspaceId, userId } = actor;
      return db.transaction(async (tx) => {
        const named = { user: [userId], team: [] as string[] };
        for (const { target } of next.policy.assignments)
          named[target.kind].push(target.id);
        const local = await tx
          .select({ id: memberships.userId })
          .from(memberships)
          .where(
            and(
              eq(memberships.workspaceId, workspaceId),
              inArray(memberships.userId, named.user),
            ),
          );
        const members = await lockPeople(
          tx,
          workspaceId,
          local.map((m) => m.id),
        );
        const manager = members.find((m) => m.userId === userId);
        if (!manager?.live || !roleHolds(manager.role, "member.manage")) {
          throw new SessionServiceError(
            "FORBIDDEN",
            "Only a workspace manager can change permissions",
          );
        }
        const held = await lockPermissionRevision(
          tx,
          workspaceId,
          "no key update",
        );
        // Also waits out a team manager changing the people of a team it names.
        const live = await tx
          .select({ id: memberTeams.id })
          .from(memberTeams)
          .where(
            and(liveTeams(workspaceId), inArray(memberTeams.id, named.team)),
          )
          .orderBy(asc(memberTeams.id))
          .for("share");
        const { current, previous } = await latest(tx, workspaceId);
        requirePermissionRevision(current.revision, next.revision);
        await requireShownTeams(tx, workspaceId, next.shown_teams ?? []);
        const { policy, changes } = previewPermissionPolicy(
          current.policy,
          next.policy,
          {
            user: new Set(members.filter((m) => m.live).map((m) => m.userId)),
            team: new Set(live.map((t) => t.id)),
            primaryOwner: held?.primaryOwner ?? null,
            previous,
          },
        );
        if (!changes.length) return current;
        const revision = current.revision + 1;
        await tx.insert(policies).values({
          workspaceId,
          revision,
          policy: storedPermissionPolicy(policy),
          changedBy: userId,
        });
        await writeSucceededReceipt(tx, actor.principal, {
          workspaceId,
          operation: "set_workspace_permissions",
          resource: { kind: "workspace", id: workspaceId },
          result: {
            revision,
            previous_revision: current.revision,
            changed: changes.length,
          },
        });
        await notifyPermissionChange(tx, workspaceId);
        return { revision, policy };
      });
    },
  };
}
