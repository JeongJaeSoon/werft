import {
  TEAM_MEMBER_ROLE_VALUES,
  type TeamMemberRole,
} from "@werft-ai/contracts";
import type {
  AgentAdminChangeResult,
  AgentAdminStore,
  AgentAdmins,
  AssignOwnerlessResult,
  SetManagingTeamResult,
  TeamActor,
} from "@werft-ai/platform";
import { roleHolds } from "@werft-ai/platform";
import { and, asc, desc, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import {
  agentOf,
  audienceLimited,
  awaitingBudget,
  emergencyStopperName,
  managingTeamName,
} from "../agents/index.ts";
import { findPgError, UUID } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agents,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
} from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  adminByManagingRole,
  administers,
  liveAdminTeam,
  liveAdminTeamMember,
  liveMember,
  ownerlessNow,
} from "./administers.ts";
import {
  emptiedByTrigger,
  lockTeamsForRule,
  teamKeepsAdmin,
} from "./managing-team-keep-one.ts";
import { lockPeople } from "./people-locks.ts";
import { notifyPermissionChange } from "./permission-store.ts";

/**
 * `administers`, inside a write: the rows that make it true are share-locked
 * so removing them waits for this transaction, or is seen by it.
 *
 * The agent row first, FOR NO KEY UPDATE, as admin and managing-team changes
 * take it before their rows: those changes queue behind this write instead
 * of crossing it, and a caller that then updates the agent already holds it.
 * Callers lock the acting person (lockedRole, lockPeople) before calling.
 */
export async function lockedAdministers(
  tx: Database,
  workspaceId: string,
  agentId: string,
  userId: string,
): Promise<boolean> {
  return (await lockedAdminBasis(tx, workspaceId, agentId, userId)) !== null;
}

/**
 * `lockedAdministers`, saying on what: `teamId` null for an admin row of
 * their own, else the lent team or the managing team they hold it through.
 */
async function lockedAdminBasis(
  tx: Database,
  workspaceId: string,
  agentId: string,
  userId: string,
): Promise<{ teamId: string | null } | null> {
  const [agent] = await tx
    .select({ managingTeamId: agents.managingTeamId })
    .from(agents)
    .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, agentId)))
    .for("no key update");
  if (!agent) return null;
  const direct = await tx
    .select({ agentId: agentAdmins.agentId })
    .from(agentAdmins)
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        eq(agentAdmins.agentId, agentId),
        eq(agentAdmins.userId, userId),
      ),
    )
    .limit(1)
    .for("share");
  if (direct.length > 0) return { teamId: null };
  const viaTeam = () =>
    tx
      .select({ teamId: agentAdminTeams.teamId })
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
  // Team rows first, in a statement of their own: a team's writers lock it
  // before its other rows, and one statement locks its rows in no set order
  // whatever FOR SHARE OF lists.
  const teams = await viaTeam().for("share", { of: memberTeams });
  if (teams.length > 0) {
    const held = await viaTeam()
      .limit(1)
      .for("share", { of: [memberTeams, agentAdminTeams, memberTeamMembers] });
    const via = held[0];
    if (via) return { teamId: via.teamId };
  }
  return (await lockedTeamRow(
    tx,
    workspaceId,
    agent.managingTeamId,
    userId,
    "admin",
  ))
    ? { teamId: agent.managingTeamId }
    : null;
}

/**
 * Whether `userId` is in the live team `teamId` with one of `roles`, both
 * rows share-locked: an archive, a removal or a role change waits for this
 * write or is seen by it. Team before member row, as team writers lock them.
 * `"admin"` asks for a row that makes an admin of an agent the team manages
 * (`adminByManagingRole`).
 */
async function lockedTeamRow(
  tx: Database,
  workspaceId: string,
  teamId: string,
  userId: string,
  wanted: readonly TeamMemberRole[] | "admin",
): Promise<boolean> {
  const [team] = await tx
    .select({ id: memberTeams.id, holds: memberTeams.holdsUnassigned })
    .from(memberTeams)
    .where(
      and(
        eq(memberTeams.workspaceId, workspaceId),
        eq(memberTeams.id, teamId),
        isNull(memberTeams.archivedAt),
      ),
    )
    .for("share");
  if (!team) return false;
  const roles =
    wanted === "admin"
      ? TEAM_MEMBER_ROLE_VALUES.filter((role) =>
          adminByManagingRole(role, team.holds),
        )
      : wanted;
  const row = await tx
    .select({ id: memberTeamMembers.id })
    .from(memberTeamMembers)
    .where(
      and(
        eq(memberTeamMembers.teamId, team.id),
        eq(memberTeamMembers.userId, userId),
        isNull(memberTeamMembers.removedAt),
        inArray(memberTeamMembers.role, [...roles]),
      ),
    )
    .limit(1)
    .for("share");
  return row.length > 0;
}

/**
 * Whether `teamId` may become an agent's managing team for this actor: any live
 * team of the workspace for an admin, else only one the actor is in.
 * Locks what it read, as `lockedTeamRow`. The holding team of migration 0243 is
 * never a destination, for anyone: its agents keep their old session
 * visibility, which another agent must not get by being moved there. `keep` is
 * the agent's current team, which may stay.
 */
export async function managingTeamAllowed(
  tx: Database,
  workspaceId: string,
  teamId: string,
  actor: { userId: string; manager: boolean },
  keep?: string,
): Promise<"ok" | "team_not_found" | "team_not_allowed" | "team_holding"> {
  if (!UUID.test(teamId)) return "team_not_found";
  const id = teamId.toLowerCase();
  let eligible: "ok" | "team_not_found" | "team_not_allowed";
  if (!actor.manager) {
    eligible = (await lockedTeamRow(tx, workspaceId, id, actor.userId, [
      "lead",
      "member",
    ]))
      ? "ok"
      : "team_not_allowed";
  } else {
    const [team] = await tx
      .select({ id: memberTeams.id })
      .from(memberTeams)
      .where(
        and(
          eq(memberTeams.workspaceId, workspaceId),
          eq(memberTeams.id, id),
          isNull(memberTeams.archivedAt),
        ),
      )
      .for("share");
    eligible = team ? "ok" : "team_not_found";
  }
  // Said only to one who could name the team anyway, so the answer does not
  // tell anyone else which team is the holding one.
  if (eligible !== "ok" || id === keep) return eligible;
  const [held] = await tx
    .select({ holds: memberTeams.holdsUnassigned })
    .from(memberTeams)
    .where(eq(memberTeams.id, id));
  return held?.holds ? "team_holding" : "ok";
}

async function setManagingTeam(
  db: Database,
  input: Parameters<AgentAdminStore["setManagingTeam"]>[0],
): Promise<SetManagingTeamResult> {
  const { actor } = input;
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  const agentId = input.agentId.toLowerCase();
  const workspaceId = actor.workspaceId;
  return db.transaction(async (tx) => {
    const people = await lockPeople(tx, workspaceId, [actor.userId]);
    const may = await actorMayManage(tx, actor, people, agentId);
    if (may === "no") return { outcome: "actor_inactive" };
    if (may === "no_agent") return { outcome: "not_found" };
    const manager = roleHolds(people[0]?.role, "agent.admin.manage");
    const [before] = await tx
      .select({ teamId: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, agentId));
    // The destination is locked as the rule's trigger locks it, before
    // managingTeamAllowed share-locks it: taking the stronger lock second
    // would deadlock two moves to the same team.
    if (
      UUID.test(input.teamId) &&
      input.teamId.toLowerCase() !== before?.teamId
    ) {
      await lockTeamsForRule(tx, [input.teamId.toLowerCase()]);
    }
    const allowed = await managingTeamAllowed(
      tx,
      workspaceId,
      input.teamId,
      { userId: actor.userId, manager },
      before?.teamId,
    );
    if (allowed !== "ok") return { outcome: allowed };
    const teamId = input.teamId.toLowerCase();
    if (before?.teamId === teamId) {
      return { outcome: "unchanged", agent: await agentRow(tx, agentId) };
    }
    if (!(await teamKeepsAdmin(tx, teamId))) {
      return { outcome: "team_empty", agentIds: [agentId] };
    }
    await tx
      .update(agents)
      .set({ managingTeamId: teamId, updatedAt: DB_NOW })
      .where(eq(agents.id, agentId));
    await writeSucceededReceipt(tx, actor.principal, {
      id: input.receiptId,
      operation: "set_agent_managing_team",
      resource: { kind: "agent", id: agentId },
      workspaceId,
      result: { from: before?.teamId ?? null, to: teamId },
    });
    await notifyPermissionChange(tx, workspaceId);
    return { outcome: "set", agent: await agentRow(tx, agentId) };
  });
}

async function agentRow(tx: Database, agentId: string) {
  const [row] = await tx
    .select({
      agent: agents,
      teamName: managingTeamName,
      audienceLimited,
      stopperName: emergencyStopperName,
      awaitingBudget: awaitingBudget(),
      ownerless: ownerlessNow(tx),
    })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (!row) throw new Error(`agent ${agentId} vanished under its lock`);
  return agentOf(
    row.agent,
    row.teamName,
    row.ownerless,
    row.audienceLimited,
    row.stopperName,
    row.awaitingBudget,
  );
}

async function listAdmins(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<AgentAdmins> {
  const people = await db
    .select({
      userId: agentAdmins.userId,
      email: users.email,
      displayName: users.displayName,
      createdBy: agentAdmins.createdBy,
      createdAt: agentAdmins.createdAt,
    })
    .from(agentAdmins)
    .innerJoin(users, eq(users.id, agentAdmins.userId))
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        eq(agentAdmins.agentId, agentId),
      ),
    )
    .orderBy(asc(agentAdmins.createdAt), asc(agentAdmins.userId));
  const teams = await db
    .select({
      teamId: agentAdminTeams.teamId,
      name: memberTeams.name,
      createdBy: agentAdminTeams.createdBy,
      createdAt: agentAdminTeams.createdAt,
    })
    .from(agentAdminTeams)
    .innerJoin(memberTeams, eq(memberTeams.id, agentAdminTeams.teamId))
    .where(
      and(
        eq(agentAdminTeams.workspaceId, workspaceId),
        eq(agentAdminTeams.agentId, agentId),
      ),
    )
    .orderBy(asc(agentAdminTeams.createdAt), asc(agentAdminTeams.teamId));
  const [managing] = await db
    .select({
      teamId: memberTeams.id,
      name: memberTeams.name,
      holdsUnassigned: memberTeams.holdsUnassigned,
    })
    .from(agents)
    .innerJoin(memberTeams, eq(memberTeams.id, agents.managingTeamId))
    .where(eq(agents.id, agentId));
  if (!managing) throw new Error(`agent ${agentId} has no managing team`);
  const members = await db
    .select({
      teamId: memberTeamMembers.teamId,
      role: memberTeamMembers.role,
      name: users.displayName,
    })
    .from(memberTeamMembers)
    .innerJoin(users, eq(users.id, memberTeamMembers.userId))
    .where(
      and(
        inArray(memberTeamMembers.teamId, [
          managing.teamId,
          ...teams.map((team) => team.teamId),
        ]),
        isNull(memberTeamMembers.removedAt),
        liveMember(db, workspaceId, memberTeamMembers.userId),
      ),
    )
    .orderBy(asc(users.displayName), asc(users.id));
  const inTeam = (teamId: string) =>
    members.filter((member) => member.teamId === teamId);
  return {
    users: people,
    teams: teams.map((team) => ({
      ...team,
      memberNames: inTeam(team.teamId).map((member) => member.name),
    })),
    managingTeam: {
      teamId: managing.teamId,
      name: managing.name,
      memberNames: inTeam(managing.teamId)
        .filter((member) =>
          adminByManagingRole(member.role, managing.holdsUnassigned),
        )
        .map((member) => member.name),
    },
  };
}

// The acting person may change this agent's admins: a live member whose role
// holds the right, or who administers the agent themselves. `people` are
// locked first by lockPeople; the agent row, locked before the admin rows,
// queues changes to one agent's admins so two admins removing each other
// cannot each hold the row the other deletes.
async function actorMayManage(
  tx: Database,
  actor: TeamActor,
  people: Awaited<ReturnType<typeof lockPeople>>,
  agentId: string,
): Promise<"yes" | "no" | "no_agent"> {
  const me = people.find((p) => p.userId === actor.userId);
  if (!me?.live) return "no";
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, actor.workspaceId),
        eq(agents.id, agentId),
        notDeleted(agents),
      ),
    )
    .for("no key update");
  const holds = roleHolds(me.role, "agent.admin.manage");
  if (!agent) return holds ? "no_agent" : "no";
  if (holds) return "yes";
  return (await lockedAdministers(tx, actor.workspaceId, agentId, actor.userId))
    ? "yes"
    : "no";
}

async function adminRowKeys(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<string[]> {
  const people = await tx
    .select({ id: agentAdmins.userId })
    .from(agentAdmins)
    .where(
      and(
        eq(agentAdmins.workspaceId, workspaceId),
        eq(agentAdmins.agentId, agentId),
      ),
    );
  const teams = await tx
    .select({ id: agentAdminTeams.teamId })
    .from(agentAdminTeams)
    .where(
      and(
        eq(agentAdminTeams.workspaceId, workspaceId),
        eq(agentAdminTeams.agentId, agentId),
      ),
    );
  return [
    ...people.map((row) => `user:${row.id}`),
    ...teams.map((row) => `team:${row.id}`),
  ];
}

const KEEP_ONE = ["agent_admins_keep_one", "agent_admin_teams_keep_one"];

/** Whether the holding team of migration 0243 is the agent's managing team. */
async function heldAgent(tx: Database, agentId: string): Promise<boolean> {
  const [row] = await tx
    .select({ holds: memberTeams.holdsUnassigned })
    .from(agents)
    .innerJoin(memberTeams, eq(memberTeams.id, agents.managingTeamId))
    .where(eq(agents.id, agentId));
  return row?.holds === true;
}

async function change(
  db: Database,
  input: Parameters<AgentAdminStore["add"]>[0],
  add: boolean,
): Promise<AgentAdminChangeResult> {
  const { actor, subject } = input;
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  if (!UUID.test(subject.id)) return { outcome: "subject_not_found" };
  const agentId = input.agentId.toLowerCase();
  const subjectId = subject.id.toLowerCase();
  const workspaceId = actor.workspaceId;
  return db.transaction(async (tx) => {
    const people = await lockPeople(
      tx,
      workspaceId,
      subject.kind === "user" ? [actor.userId, subjectId] : [actor.userId],
    );
    const may = await actorMayManage(tx, actor, people, agentId);
    if (may === "no") return { outcome: "actor_inactive" };
    if (may === "no_agent") return { outcome: "not_found" };
    // An agent of the holding team keeps an admin row; any other agent's
    // admins are its managing team's members, and its rows may all go. Read
    // under the agent row lock taken above, so two removals of its last two
    // admins queue and the second is refused here rather than by the trigger
    // at commit.
    if (!add && (await heldAgent(tx, agentId))) {
      const rows = await adminRowKeys(tx, workspaceId, agentId);
      if (rows.length === 1 && rows[0] === `${subject.kind}:${subjectId}`) {
        return { outcome: "last_admin" };
      }
    }

    let changed: boolean;
    if (subject.kind === "user") {
      if (add) {
        const live = people.some((p) => p.userId === subjectId && p.live);
        if (!live) return { outcome: "subject_not_found" };
        const inserted = await tx
          .insert(agentAdmins)
          .values({
            workspaceId,
            agentId,
            userId: subjectId,
            createdBy: actor.userId,
          })
          .onConflictDoNothing()
          .returning({ userId: agentAdmins.userId });
        changed = inserted.length > 0;
      } else {
        const deleted = await tx
          .delete(agentAdmins)
          .where(
            and(
              eq(agentAdmins.workspaceId, workspaceId),
              eq(agentAdmins.agentId, agentId),
              eq(agentAdmins.userId, subjectId),
            ),
          )
          .returning({ userId: agentAdmins.userId });
        changed = deleted.length > 0;
      }
    } else if (add) {
      const [team] = await tx
        .select({ id: memberTeams.id })
        .from(memberTeams)
        .where(
          and(
            eq(memberTeams.workspaceId, workspaceId),
            eq(memberTeams.id, subjectId),
            isNull(memberTeams.archivedAt),
          ),
        )
        .for("share");
      if (!team) return { outcome: "subject_not_found" };
      // An admin team makes all its members admins, so only a team manager
      // lends one. The role is the one lockPeople holds now, not the one the
      // service saw. Rows already there stay.
      const me = people.find((p) => p.userId === actor.userId);
      if (!roleHolds(me?.role, "team.manage")) {
        return { outcome: "team_not_allowed" };
      }
      const inserted = await tx
        .insert(agentAdminTeams)
        .values({
          workspaceId,
          agentId,
          teamId: subjectId,
          createdBy: actor.userId,
        })
        .onConflictDoNothing()
        .returning({ teamId: agentAdminTeams.teamId });
      changed = inserted.length > 0;
    } else {
      const deleted = await tx
        .delete(agentAdminTeams)
        .where(
          and(
            eq(agentAdminTeams.workspaceId, workspaceId),
            eq(agentAdminTeams.agentId, agentId),
            eq(agentAdminTeams.teamId, subjectId),
          ),
        )
        .returning({ teamId: agentAdminTeams.teamId });
      changed = deleted.length > 0;
    }

    if (changed) {
      await writeSucceededReceipt(tx, actor.principal, {
        id: input.receiptId,
        operation: add ? "add_agent_admin" : "remove_agent_admin",
        resource: { kind: "agent", id: agentId },
        workspaceId,
        result: { subject: { kind: subject.kind, id: subjectId } },
      });
      await notifyPermissionChange(tx, workspaceId);
    }
    return {
      outcome: changed ? (add ? "added" : "removed") : "unchanged",
      admins: await listAdmins(tx, workspaceId, agentId),
    };
  });
}

/** The agent is not archived and no one live administers it now (`ownerlessNow`). */
async function ownerlessAgent(tx: Database, agentId: string) {
  const [row] = await tx
    .select({ ownerless: ownerlessNow(tx) })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.ownerless === true;
}

// Rolls back an admin row that still left no live admin.
const stillOwnerless = new TxSignal("still_ownerless");

// Every sampled team member went between the unlocked read and the locks:
// others may be live, and a fresh read may find them.
const sampleGone = new TxSignal("sample_gone");
export const SAMPLE_ATTEMPTS = 3;

/**
 * `assignOwnerlessOnce`, again while a full sample of the team went
 * meanwhile; `subject_changing` once the attempts run out. `readMembers` is
 * the unlocked read of the team's live members; tests stand in for it.
 */
export async function assignOwnerless(
  db: Database,
  input: Parameters<AgentAdminStore["assignOwnerless"]>[0],
  readMembers: typeof liveTeamMemberIds = liveTeamMemberIds,
): Promise<AssignOwnerlessResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await assignOwnerlessOnce(db, input, readMembers);
    } catch (error) {
      if (!sampleGone.caught(error)) throw error;
      if (attempt === SAMPLE_ATTEMPTS) return { outcome: "subject_changing" };
    }
  }
}

/**
 * Locks in the order the admin changes above take them: the people, the
 * agent row, then the team row and its member rows (share). For a team the
 * people are some of its live members too, read unlocked first: a suspension takes
 * the user and membership rows and nothing of the team, so only those locks
 * make it wait for this write or be read here. A team's archive or a
 * member's removal takes the people, then the team row, and never the agent
 * row, so none of them waits on this write while holding what it needs: one
 * waits and then reads what the other committed.
 */
async function assignOwnerlessOnce(
  db: Database,
  input: Parameters<AgentAdminStore["assignOwnerless"]>[0],
  readMembers: typeof liveTeamMemberIds,
): Promise<AssignOwnerlessResult> {
  const { actor, subject } = input;
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  if (!UUID.test(subject.id)) return { outcome: "subject_not_found" };
  const agentId = input.agentId.toLowerCase();
  const subjectId = subject.id.toLowerCase();
  const workspaceId = actor.workspaceId;
  const inactive = (
    reason: Extract<
      AssignOwnerlessResult,
      { outcome: "subject_inactive" }
    >["reason"],
  ) => ({ outcome: "subject_inactive" as const, reason });
  try {
    return await db.transaction(async (tx): Promise<AssignOwnerlessResult> => {
      const members =
        subject.kind === "team"
          ? await readMembers(tx, workspaceId, subjectId)
          : [];
      const sampled = new Set(members);
      const people = await lockPeople(
        tx,
        workspaceId,
        subject.kind === "user"
          ? [actor.userId, subjectId]
          : [actor.userId, ...members],
      );
      const me = people.find((p) => p.userId === actor.userId);
      if (!me?.live || !roleHolds(me.role, "agent.ownerless.manage")) {
        return { outcome: "actor_inactive" };
      }
      const [agent] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            eq(agents.id, agentId),
            notDeleted(agents),
          ),
        )
        .for("no key update");
      if (!agent) return { outcome: "not_found" };
      if (!(await ownerlessAgent(tx, agentId))) {
        return { outcome: "not_ownerless" };
      }
      if (subject.kind === "user") {
        const person = people.find((p) => p.userId === subjectId);
        if (!person) return { outcome: "subject_not_found" };
        if (!person.live) return inactive("user_disabled");
        const [added] = await tx
          .insert(agentAdmins)
          .values({
            workspaceId,
            agentId,
            userId: subjectId,
            createdBy: actor.userId,
          })
          .onConflictDoNothing()
          .returning({ agentId: agentAdmins.agentId });
        if (!added) return { outcome: "not_ownerless" };
      } else {
        const [team] = await tx
          .select({ archivedAt: memberTeams.archivedAt })
          .from(memberTeams)
          .where(
            and(
              eq(memberTeams.workspaceId, workspaceId),
              eq(memberTeams.id, subjectId),
            ),
          )
          .for("share");
        if (!team) return { outcome: "subject_not_found" };
        if (team.archivedAt !== null) return inactive("team_archived");
        // Live as read under the people locks above; someone added since
        // was not locked and does not count.
        const live = people
          .filter((p) => p.live && sampled.has(p.userId))
          .map((p) => p.userId);
        // Share-locked, so a removal waits for this write instead of
        // emptying the team under it.
        const [someone] =
          live.length === 0
            ? []
            : await tx
                .select({ id: memberTeamMembers.id })
                .from(memberTeamMembers)
                .where(
                  and(
                    eq(memberTeamMembers.teamId, subjectId),
                    inArray(memberTeamMembers.userId, live),
                    isNull(memberTeamMembers.removedAt),
                  ),
                )
                .limit(1)
                .for("share");
        if (!someone) {
          if (members.length === TEAM_MEMBERS_LOCKED) throw sampleGone.abort();
          return inactive("team_no_active_member");
        }
        const [added] = await tx
          .insert(agentAdminTeams)
          .values({
            workspaceId,
            agentId,
            teamId: subjectId,
            createdBy: actor.userId,
          })
          .onConflictDoNothing()
          .returning({ agentId: agentAdminTeams.agentId });
        // Already its admin: the team got someone live back since the check
        // above, so the agent is not ownerless and this naming adds nothing.
        if (!added) return { outcome: "not_ownerless" };
      }
      // The one rule the list reads: whoever was named must leave a live
      // admin, whatever committed since the checks above.
      if (await ownerlessAgent(tx, agentId)) throw stillOwnerless.abort();
      await writeSucceededReceipt(tx, actor.principal, {
        id: input.receiptId,
        operation: "assign_ownerless_agent_admin",
        resource: { kind: "agent", id: agentId },
        workspaceId,
        result: { subject: { kind: subject.kind, id: subjectId } },
      });
      return {
        outcome: "assigned",
        agent: await agentRow(tx, agentId),
        admins: await listAdmins(tx, workspaceId, agentId),
      };
    });
  } catch (error) {
    if (stillOwnerless.caught(error)) {
      return inactive(
        subject.kind === "user" ? "user_disabled" : "team_no_active_member",
      );
    }
    throw error;
  }
}

// One live member is enough to name a team; a few more keep a suspension of
// one of them from refusing the naming, and the cap keeps a large team from
// locking every member (or passing a bind parameter per member).
export const TEAM_MEMBERS_LOCKED = 20;

/** Some of the team's live members, unlocked: who the naming locks first. */
async function liveTeamMemberIds(
  tx: Database,
  workspaceId: string,
  teamId: string,
) {
  const rows = await tx
    .select({ userId: memberTeamMembers.userId })
    .from(memberTeamMembers)
    .innerJoin(
      memberTeams,
      and(
        eq(memberTeams.id, memberTeamMembers.teamId),
        eq(memberTeams.workspaceId, workspaceId),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, workspaceId),
        eq(memberships.userId, memberTeamMembers.userId),
        isNull(memberships.disabledAt),
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, memberTeamMembers.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(memberTeamMembers.teamId, teamId),
        isNull(memberTeamMembers.removedAt),
      ),
    )
    .orderBy(asc(memberTeamMembers.userId))
    .limit(TEAM_MEMBERS_LOCKED);
  return rows.map((row) => row.userId);
}

async function listOwnerless(
  db: Database,
  workspaceId: string,
  limit: number,
): ReturnType<AgentAdminStore["listOwnerless"]> {
  if (!UUID.test(workspaceId)) return { items: [], count: 0 };
  const where = and(
    eq(agents.workspaceId, workspaceId),
    notDeleted(agents),
    ownerlessNow(db),
  );
  const hasRows = sql<boolean>`(${exists(
    db
      .select({ one: sql`1` })
      .from(agentAdmins)
      .where(eq(agentAdmins.agentId, agents.id)),
  )} or ${exists(
    db
      .select({ one: sql`1` })
      .from(agentAdminTeams)
      .where(eq(agentAdminTeams.agentId, agents.id)),
  )})`;
  // One statement, so the items and the count read the same moment.
  const rows = await db
    .select({
      agent: agents,
      teamName: managingTeamName,
      audienceLimited,
      stopperName: emergencyStopperName,
      awaitingBudget: awaitingBudget(),
      hasRows,
      count: sql<number>`(count(*) over ())::int`,
    })
    .from(agents)
    .where(where)
    .orderBy(sql`${agents.ownerlessSince} asc nulls last`, asc(agents.id))
    .limit(limit);
  return {
    items: rows.map((row) => ({
      agent: agentOf(
        row.agent,
        row.teamName,
        true,
        row.audienceLimited,
        row.stopperName,
        row.awaitingBudget,
      ),
      reason: row.hasRows
        ? ("admins_inactive" as const)
        : ("no_admin" as const),
    })),
    count: rows[0]?.count ?? 0,
  };
}

export function createPostgresAgentAdminStore(db: Database): AgentAdminStore {
  return {
    async list(workspaceId, agentId) {
      if (!UUID.test(workspaceId) || !UUID.test(agentId)) return null;
      const id = agentId.toLowerCase();
      const [agent] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(and(eq(agents.workspaceId, workspaceId), eq(agents.id, id)));
      if (!agent) return null;
      return listAdmins(db, workspaceId, id);
    },
    add: (input) => change(db, input, true),
    // A team archive does not take the agent row, so it can commit between
    // the count in change and the commit; the trigger then refuses there.
    remove: (input) =>
      change(db, input, false).catch((error: unknown) => {
        const constraint = findPgError(error, "23514")?.constraint;
        if (KEEP_ONE.includes(String(constraint))) {
          return { outcome: "last_admin" as const };
        }
        throw error;
      }),
    // The trigger refuses only what the store's own count missed.
    setManagingTeam: (input) =>
      setManagingTeam(db, input).catch((error: unknown) => {
        const agentIds = emptiedByTrigger(error);
        if (agentIds) return { outcome: "team_empty" as const, agentIds };
        throw error;
      }),
    listOwnerless: (workspaceId, limit) =>
      listOwnerless(db, workspaceId, limit),
    assignOwnerless: (input) => assignOwnerless(db, input),
    async listAdministered(workspaceId, userId, limit) {
      if (!UUID.test(workspaceId) || !UUID.test(userId)) return [];
      const rows = await db
        .select({
          agent: agents,
          teamName: managingTeamName,
          audienceLimited,
          stopperName: emergencyStopperName,
          awaitingBudget: awaitingBudget(),
          ownerless: ownerlessNow(db),
        })
        .from(agents)
        .where(
          and(
            eq(agents.workspaceId, workspaceId),
            notDeleted(agents),
            administers(db, workspaceId, userId.toLowerCase(), agents.id),
            liveMember(db, workspaceId, userId.toLowerCase()),
          ),
        )
        .orderBy(desc(agents.createdAt), desc(agents.id))
        .limit(limit);
      return rows.map((row) =>
        agentOf(
          row.agent,
          row.teamName,
          row.ownerless,
          row.audienceLimited,
          row.stopperName,
          row.awaitingBudget,
        ),
      );
    },
  };
}
