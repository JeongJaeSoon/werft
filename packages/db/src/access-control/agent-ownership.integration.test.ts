import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { type Caller, callerFor, type TeamActor } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresAgentStore } from "../agents/agents.ts";
import { createPostgresManagingTeamStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agents,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { emptyAdminTeam } from "../testing/empty-admin-team.ts";
import { type FixtureAdmin, fixtureAgent } from "../testing/fixture-agent.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { reconcileAgentOwnership } from "./agent-ownership.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("agent ownership on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_ownership_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await database?.drop();
  }, 60_000);

  const admins = () => createPostgresAgentAdminStore(db);
  const pass = () =>
    reconcileAgentOwnership(db, { limit: 1000, dryRun: false });

  async function person(workspaceId: string, role: WorkspaceRole = "member") {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
    return userId;
  }

  async function setup() {
    const workspaceId = randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: `ws-${workspaceId.slice(0, 8)}`,
      name: "ws",
    });
    const ownerId = await person(workspaceId, "owner");
    const owner: Caller = callerFor(
      {
        kind: "user",
        id: ownerId,
        workspace_id: workspaceId,
        role: "owner",
        scopes: [...scopesForRole("owner")],
      },
      { kind: "web" },
      randomUUID(),
    );
    const actor: TeamActor = {
      principal: owner,
      workspaceId,
      userId: ownerId,
    };
    return { workspaceId, ownerId, actor };
  }

  async function team(
    workspaceId: string,
    members: { userId: string; role?: "manager" | "member" }[] = [],
  ) {
    const teamId = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: teamId, workspaceId, name: `team-${teamId.slice(0, 8)}` });
    for (const { userId, role } of members) {
      await db.insert(memberTeamMembers).values({
        id: randomUUID(),
        workspaceId,
        teamId,
        userId,
        role: role ?? "member",
      });
    }
    return teamId;
  }

  // As the holding team of migration 0243: its lead administers its agents,
  // its members do not.
  const hold = (teamId: string) =>
    db
      .update(memberTeams)
      .set({ holdsUnassigned: true })
      .where(eq(memberTeams.id, teamId));

  // The message of a refused write, drizzle's wrapper unwrapped.
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => "accepted",
      (error: { cause?: { message?: string }; message?: string }) =>
        String(error.cause?.message ?? error.message),
    );

  async function agent(
    workspaceId: string,
    managingTeamId: string,
    admin?: FixtureAdmin,
  ) {
    const id = randomUUID();
    await fixtureAgent(
      db,
      {
        id,
        workspaceId,
        managingTeamId,
        slug: `agent-${id.slice(0, 8)}`,
        name: "agent",
      },
      admin,
    );
    return id;
  }

  async function since(agentId: string): Promise<Date | null> {
    const [row] = await db
      .select({ at: agents.ownerlessSince })
      .from(agents)
      .where(eq(agents.id, agentId));
    return row?.at ?? null;
  }

  // An agent whose one owner is a member who holds it through `how`.
  async function ownedOnce(how: "direct" | "lead" | "admin_team") {
    const ctx = await setup();
    const userId = await person(ctx.workspaceId);
    const managing = await team(
      ctx.workspaceId,
      how === "lead" ? [{ userId, role: "manager" }] : [{ userId }],
    );
    const lentTeam =
      how === "admin_team"
        ? await team(ctx.workspaceId, [{ userId, role: "manager" }])
        : null;
    const agentId = await agent(
      ctx.workspaceId,
      managing,
      how === "direct"
        ? { userId }
        : lentTeam
          ? { teamId: lentTeam }
          : undefined,
    );
    await pass();
    expect(await since(agentId)).toBeNull();
    return { ...ctx, userId, managing, agentId, lentTeam };
  }

  async function flaggedAfterPass(agentId: string) {
    const result = await pass();
    expect(result.flagged).toContain(agentId);
    expect(await since(agentId)).toBeInstanceOf(Date);
  }

  test("disabling the account of the only manager flags the agent", async () => {
    const { userId, agentId } = await ownedOnce("direct");
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, userId));
    await flaggedAfterPass(agentId);
  });

  test("disabling the membership of the only manager flags the agent", async () => {
    const { userId, agentId, workspaceId } = await ownedOnce("direct");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(
        and(
          eq(memberships.workspaceId, workspaceId),
          eq(memberships.userId, userId),
        ),
      );
    await flaggedAfterPass(agentId);
  });

  const setDisabled = (
    ctx: { workspaceId: string; userId: string },
    disabled: boolean,
  ) =>
    db
      .update(memberships)
      .set({ disabledAt: disabled ? new Date() : null })
      .where(
        and(
          eq(memberships.workspaceId, ctx.workspaceId),
          eq(memberships.userId, ctx.userId),
        ),
      );

  test("the managing team's only member never leaves; the holding team's only lead does, and flags the agent", async () => {
    const { userId, managing, agentId } = await ownedOnce("lead");
    const leave = async () => {
      await db
        .update(memberTeamMembers)
        .set({ removedAt: new Date() })
        .where(
          and(
            eq(memberTeamMembers.teamId, managing),
            eq(memberTeamMembers.userId, userId),
          ),
        );
    };
    expect(await refusal(leave())).toContain("would be left with no admin");
    expect((await pass()).flagged).not.toContain(agentId);
    await hold(managing);
    await leave();
    await flaggedAfterPass(agentId);
  });

  test("demoting the holding team's only manager flags the agent; any other team keeps its only one", async () => {
    const { userId, managing, agentId } = await ownedOnce("lead");
    const demote = async () => {
      await db
        .update(memberTeamMembers)
        .set({ role: "member" })
        .where(
          and(
            eq(memberTeamMembers.teamId, managing),
            eq(memberTeamMembers.userId, userId),
          ),
        );
    };
    expect(await refusal(demote())).toContain("would be left with no manager");
    expect((await pass()).flagged).not.toContain(agentId);
    await hold(managing);
    await demote();
    await flaggedAfterPass(agentId);
  });

  test("the only direct manager row goes where the managing team's manager holds the agent, and the agent stays owned", async () => {
    const { userId, agentId, actor, workspaceId, managing } =
      await ownedOnce("direct");
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId,
      teamId: managing,
      userId: await person(workspaceId),
      role: "manager",
    });
    const removed = await admins().remove({
      actor,
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "user", id: userId },
    });
    expect(removed.outcome).toBe("removed");
    expect((await pass()).flagged).not.toContain(agentId);
    expect(await since(agentId)).toBeNull();
  });

  test("in the holding team, removing the only direct manager is refused, beside an additional team no one is live in too; once disabled they go", async () => {
    const ctx = await ownedOnce("direct");
    const { userId, agentId, actor, workspaceId, managing } = ctx;
    await hold(managing);
    const remove = () =>
      admins().remove({
        actor,
        receiptId: randomUUID(),
        agentId,
        subject: { kind: "user", id: userId },
      });
    expect((await remove()).outcome).toBe("last_manager");
    await emptyAdminTeam(db, workspaceId, agentId);
    expect((await remove()).outcome).toBe("last_manager");
    await setDisabled(ctx, true);
    expect((await remove()).outcome).toBe("removed");
    await flaggedAfterPass(agentId);
  });

  test("removing or archiving the only additional team flags the agent", async () => {
    // In the holding team, whose member does not hold the agent.
    const removedCase = await ownedOnce("admin_team");
    await hold(removedCase.managing);
    await emptyAdminTeam(db, removedCase.workspaceId, removedCase.agentId);
    await setDisabled(removedCase, true);
    const removed = await admins().remove({
      actor: removedCase.actor,
      receiptId: randomUUID(),
      agentId: removedCase.agentId,
      subject: { kind: "team", id: removedCase.lentTeam ?? "" },
    });
    expect(removed.outcome).toBe("removed");
    await flaggedAfterPass(removedCase.agentId);

    const archivedCase = await ownedOnce("admin_team");
    await hold(archivedCase.managing);
    await db
      .update(memberTeams)
      .set({ archivedAt: new Date() })
      .where(eq(memberTeams.id, archivedCase.lentTeam ?? ""));
    await flaggedAfterPass(archivedCase.agentId);
  });

  test("a move to a team with no active manager is refused; to a team with one it stays owned", async () => {
    const { workspaceId, userId, agentId, actor } = await ownedOnce("lead");
    const move = async (teamId: string) =>
      createPostgresManagingTeamStore(db).set({
        actor,
        receiptId: randomUUID(),
        agentId,
        teamId,
        keep: {},
      });
    for (const members of [[], [{ userId }]]) {
      expect(await move(await team(workspaceId, members))).toEqual({
        outcome: "team_empty",
        agentIds: [agentId],
      });
    }
    const moved = await move(
      await team(workspaceId, [{ userId, role: "manager" }]),
    );
    expect(moved.outcome).toBe("set");
    if (moved.outcome === "set")
      expect(moved.agent.without_manager).toBe(false);
    expect((await pass()).flagged).not.toContain(agentId);
  });

  test("an owner on another branch keeps the agent unflagged; workspace owners do not count", async () => {
    const { workspaceId, userId, managing, agentId } =
      await ownedOnce("direct");
    const lead = await person(workspaceId);
    await db.insert(memberTeamMembers).values({
      id: randomUUID(),
      workspaceId,
      teamId: managing,
      userId: lead,
      role: "manager",
    });
    await db
      .update(users)
      .set({ disabledAt: new Date() })
      .where(eq(users.id, userId));
    const result = await pass();
    expect(result.flagged).not.toContain(agentId);
    expect(await since(agentId)).toBeNull();

    // The workspace owner is a live member here and administers nothing of it.
    // In the holding team the demoted lead holds nothing either.
    await hold(managing);
    await db
      .update(memberTeamMembers)
      .set({ role: "member" })
      .where(eq(memberTeamMembers.userId, lead));
    await flaggedAfterPass(agentId);
    const row = await createPostgresAgentStore(db).get(workspaceId, agentId);
    expect(row?.agent.without_manager).toBe(true);
    expect(row?.agent.without_manager_since).not.toBeNull();
  });

  // Each starts from an agent of the holding team flagged by a pass.
  async function flagged() {
    const ctx = await ownedOnce("direct");
    await hold(ctx.managing);
    await emptyAdminTeam(db, ctx.workspaceId, ctx.agentId);
    // A person who is there to manage it cannot be its last to go.
    await setDisabled(ctx, true);
    await db.delete(agentAdmins).where(eq(agentAdmins.agentId, ctx.agentId));
    await setDisabled(ctx, false);
    await flaggedAfterPass(ctx.agentId);
    return ctx;
  }

  test("adding a manager user or an additional team clears the mark at the next pass", async () => {
    // Both flagged before either is named: flagging runs a pass of its own.
    const byUser = await flagged();
    const byTeam = await flagged();
    const added = await admins().add({
      actor: byUser.actor,
      receiptId: randomUUID(),
      agentId: byUser.agentId,
      subject: { kind: "user", id: byUser.userId },
    });
    expect(added.outcome).toBe("added");
    expect(await since(byUser.agentId)).toBeInstanceOf(Date);

    const lent = await team(byTeam.workspaceId, [
      { userId: byTeam.userId, role: "manager" },
    ]);
    const addedTeam = await admins().add({
      actor: byTeam.actor,
      receiptId: randomUUID(),
      agentId: byTeam.agentId,
      subject: { kind: "team", id: lent },
    });
    expect(addedTeam.outcome).toBe("added");
    expect(await since(byTeam.agentId)).toBeInstanceOf(Date);
    const result = await pass();
    expect(result.cleared).toEqual(
      expect.arrayContaining([byUser.agentId, byTeam.agentId]),
    );
    expect(await since(byUser.agentId)).toBeNull();
    expect(await since(byTeam.agentId)).toBeNull();
  });

  test("moving to a team with a live member reads owned at once, and the next pass clears the mark", async () => {
    const ctx = await flagged();
    const led = await team(ctx.workspaceId, [
      { userId: ctx.userId, role: "manager" },
    ]);
    const moved = await createPostgresManagingTeamStore(db).set({
      actor: ctx.actor,
      receiptId: randomUUID(),
      agentId: ctx.agentId,
      teamId: led,
      keep: {},
    });
    expect(moved.outcome).toBe("set");
    if (moved.outcome === "set") {
      expect(moved.agent.without_manager).toBe(false);
      expect(moved.agent.without_manager_since).not.toBeNull();
    }
    expect((await pass()).cleared).toContain(ctx.agentId);
    expect(await since(ctx.agentId)).toBeNull();
  });

  test("naming a lead of the holding team clears the mark at the next pass", async () => {
    const ctx = await flagged();
    await db
      .update(memberTeamMembers)
      .set({ role: "manager" })
      .where(
        and(
          eq(memberTeamMembers.teamId, ctx.managing),
          eq(memberTeamMembers.userId, ctx.userId),
        ),
      );
    expect(await since(ctx.agentId)).toBeInstanceOf(Date);
    const result = await pass();
    expect(result.cleared).toContain(ctx.agentId);
    expect(await since(ctx.agentId)).toBeNull();
  });

  test("a manager added then removed before the next pass keeps the same period", async () => {
    const ctx = await flagged();
    const first = await since(ctx.agentId);
    await admins().add({
      actor: ctx.actor,
      receiptId: randomUUID(),
      agentId: ctx.agentId,
      subject: { kind: "user", id: ctx.userId },
    });
    await setDisabled(ctx, true);
    await admins().remove({
      actor: ctx.actor,
      receiptId: randomUUID(),
      agentId: ctx.agentId,
      subject: { kind: "user", id: ctx.userId },
    });
    await pass();
    expect(await since(ctx.agentId)).toEqual(first);
  });

  test("a team-side succession no pass saw keeps the same period", async () => {
    const ctx = await flagged();
    const first = await since(ctx.agentId);
    const lead = (role: "manager" | "member") =>
      db
        .update(memberTeamMembers)
        .set({ role })
        .where(
          and(
            eq(memberTeamMembers.teamId, ctx.managing),
            eq(memberTeamMembers.userId, ctx.userId),
          ),
        );
    await lead("manager");
    await lead("member");
    await pass();
    expect(await since(ctx.agentId)).toEqual(first);
  });

  test("a dry run writes nothing; an archived agent is never marked and loses its mark, a deleted one is left alone", async () => {
    const { workspaceId, ownerId } = await setup();
    const leaderless = await team(workspaceId);
    const live = await agent(workspaceId, leaderless);
    const archived = await agent(workspaceId, leaderless);
    const deleted = await agent(workspaceId, leaderless);
    await db
      .update(agents)
      .set({ status: "archived" })
      .where(eq(agents.id, archived));
    await db
      .update(agents)
      .set({ status: "archived", deletedAt: new Date(), deletedBy: ownerId })
      .where(eq(agents.id, deleted));

    const dry = await reconcileAgentOwnership(db, {
      limit: 1000,
      dryRun: true,
    });
    expect(dry.flagged).toContain(live);
    expect(await since(live)).toBeNull();

    const result = await pass();
    expect(result.flagged).toContain(live);
    expect(result.flagged).not.toContain(archived);
    expect(result.flagged).not.toContain(deleted);
    expect(await since(archived)).toBeNull();
    expect(await since(deleted)).toBeNull();

    // A mark from before the archive goes; a deleted row is not touched.
    const markedAt = new Date("2026-01-01T00:00:00Z");
    await db
      .update(agents)
      .set({ ownerlessSince: markedAt })
      .where(inArray(agents.id, [archived, deleted]));
    expect((await pass()).cleared).toContain(archived);
    expect(await since(archived)).toBeNull();
    expect(await since(deleted)).toEqual(markedAt);
  });

  test("a dry run keeps a mark it would clear, and each side stops at the limit", async () => {
    const first = await flagged();
    const owned = [first, await flagged()];
    for (const ctx of owned) {
      await db.insert(agentAdmins).values({
        workspaceId: ctx.workspaceId,
        agentId: ctx.agentId,
        userId: ctx.userId,
      });
    }
    const ids = owned.map(({ agentId }) => agentId);
    const dry = await reconcileAgentOwnership(db, {
      limit: 1000,
      dryRun: true,
    });
    expect(dry.cleared).toEqual(expect.arrayContaining(ids));
    for (const id of ids) expect(await since(id)).toBeInstanceOf(Date);

    const leaderless = await team(first.workspaceId);
    await agent(first.workspaceId, leaderless);
    await agent(first.workspaceId, leaderless);
    const one = await reconcileAgentOwnership(db, { limit: 1, dryRun: false });
    expect(one.flagged).toHaveLength(1);
    expect(one.cleared).toHaveLength(1);
    const next = await reconcileAgentOwnership(db, {
      limit: 1,
      dryRun: false,
    });
    expect(next.flagged).toHaveLength(1);
    expect(next.cleared).toHaveLength(1);
    expect([...one.cleared, ...next.cleared].sort()).toEqual([...ids].sort());
    for (const id of ids) expect(await since(id)).toBeNull();
  });
});
