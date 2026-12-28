import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Caller } from "@werft-ai/platform";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../schema.ts";
import {
  agentAdminTeams,
  memberships,
  receipts,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { allowOf } from "../testing/member-manage-allow.ts";
import { acting, idOf, person } from "../testing/people.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";
import { createDatabaseAgentAuthority } from "./agent-authority.ts";
import { createPostgresWorkspaceKeyStore } from "./api-keys.ts";
import { createPostgresTeamStore } from "./member-teams.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("teams as agent managers on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "agent_admin_teams_it" });
    pool = new Pool({ connectionString: database.url, max: 8 });
    db = drizzle(pool, { schema });
  }, 60_000);

  afterAll(async () => {
    await pool.end();
    await database.drop();
  }, 60_000);

  async function workspace() {
    const workspaceId = randomUUID();
    const slug = `ws-${workspaceId.slice(0, 8)}`;
    await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
    return workspaceId;
  }

  // Made with its creator as owner, as the API makes one, unless another is named.
  async function agent(
    workspaceId: string,
    createdBy: string,
    adminId = createdBy,
  ) {
    const id = randomUUID();
    await fixtureAgent(
      db,
      {
        id,
        workspaceId,
        managingTeamId: await fixtureTeam(db, workspaceId),
        slug: `a-${id.slice(0, 8)}`,
        name: "agent",
        createdBy,
      },
      { userId: adminId },
    );
    return id;
  }

  const teams = () => createPostgresTeamStore(db);
  const admins = () => createPostgresAgentAdminStore(db);
  const authority = () => createDatabaseAgentAuthority(db);

  async function newTeam(by: Caller, name = `team-${randomUUID()}`) {
    const result = await teams().create({
      actor: acting(by),
      receiptId: randomUUID(),
      teamId: randomUUID(),
      name,
    });
    if (result.outcome !== "created") throw new Error(result.outcome);
    return result.team;
  }

  const member = (by: Caller, teamId: string, who: Caller, add = true) =>
    teams()[add ? "addMember" : "removeMember"]({
      actor: acting(by),
      receiptId: randomUUID(),
      teamId,
      userId: idOf(who),
    });

  test("a team administers an agent through its live members, read at every decision", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const managed = await person(db, workspaceId, "member");
    const outside = await person(db, workspaceId, "member");
    const agentId = await agent(workspaceId, idOf(owner));
    const team = await newTeam(owner);
    await member(owner, team.id, managed);
    const relationTo = (who: Caller) =>
      authority().relationTo(workspaceId, agentId, idOf(who));

    expect(await relationTo(managed)).toBeNull();
    const assigned = await admins().add({
      actor: acting(owner),
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "team", id: team.id },
    });
    expect(assigned).toMatchObject({
      outcome: "added",
      admins: { teams: [{ teamId: team.id, name: team.name }] },
    });
    expect(await relationTo(managed)).toBe("manager");
    expect(await relationTo(outside)).toBeNull();
    expect(
      (await admins().listAdministered(workspaceId, idOf(managed), 50)).map(
        ({ agent, relation }) => [agent.id, relation],
      ),
    ).toEqual([[agentId, "manager"]]);

    // Out of the team: out of the agent, from the next read on.
    await member(owner, team.id, managed, false);
    expect(await relationTo(managed)).toBeNull();
    expect(
      await admins().listAdministered(workspaceId, idOf(managed), 50),
    ).toEqual([]);

    // Back in, then a disabled membership holds nothing through the team.
    await member(owner, team.id, managed);
    expect(await relationTo(managed)).toBe("manager");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(managed)));
    expect(await relationTo(managed)).toBeNull();
    await db
      .update(memberships)
      .set({ disabledAt: null })
      .where(eq(memberships.userId, idOf(managed)));
    expect(await relationTo(managed)).toBe("manager");

    // Deleting the team ends what it lent.
    await teams().delete({
      actor: acting(owner),
      receiptId: randomUUID(),
      teamId: team.id,
    });
    expect(await relationTo(managed)).toBeNull();
    expect(
      await db
        .select()
        .from(agentAdminTeams)
        .where(eq(agentAdminTeams.agentId, agentId)),
    ).toEqual([]);
  });

  test("who may change an agent's managers, and to whom", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const creator = await person(db, workspaceId, "member");
    const plain = await person(db, workspaceId, "member");
    const agentId = await agent(workspaceId, idOf(creator), idOf(owner));
    const change = (
      by: Caller,
      subject: { kind: "user" | "team"; id: string },
      add = true,
    ) =>
      admins()[add ? "add" : "remove"]({
        actor: acting(by),
        receiptId: randomUUID(),
        agentId,
        subject,
      });

    // A plain member does not hold the right; an owner does.
    expect(await change(plain, { kind: "user", id: idOf(plain) })).toEqual({
      outcome: "actor_inactive",
    });
    expect(
      await change(owner, { kind: "user", id: idOf(creator) }),
    ).toMatchObject({ outcome: "added" });
    // The agent's manager may name another.
    expect(
      await change(creator, { kind: "user", id: idOf(plain) }),
    ).toMatchObject({ outcome: "added" });
    expect(
      await change(creator, { kind: "user", id: idOf(plain) }),
    ).toMatchObject({ outcome: "unchanged" });
    expect(await change(owner, { kind: "user", id: randomUUID() })).toEqual({
      outcome: "subject_not_found",
    });
    // A disabled member cannot be named an owner.
    const gone = await person(db, workspaceId, "member");
    await db
      .update(memberships)
      .set({ disabledAt: new Date() })
      .where(eq(memberships.userId, idOf(gone)));
    expect(await change(owner, { kind: "user", id: idOf(gone) })).toEqual({
      outcome: "subject_not_found",
    });
    expect(await change(owner, { kind: "team", id: randomUUID() })).toEqual({
      outcome: "subject_not_found",
    });
    const elsewhere = await workspace();
    const foreignTeam = await newTeam(await person(db, elsewhere, "owner"));
    expect(await change(owner, { kind: "team", id: foreignTeam.id })).toEqual({
      outcome: "subject_not_found",
    });
    expect(
      await admins().add({
        actor: acting(owner),
        receiptId: randomUUID(),
        agentId: randomUUID(),
        subject: { kind: "user", id: idOf(plain) },
      }),
    ).toEqual({ outcome: "not_found" });

    expect(
      await change(owner, { kind: "user", id: idOf(plain) }, false),
    ).toMatchObject({ outcome: "removed" });
    expect(
      await authority().relationTo(workspaceId, agentId, idOf(plain)),
    ).toBeNull();
    const listed = await admins().list(workspaceId, agentId);
    expect(listed?.users.map((u) => u.userId).sort()).toEqual(
      [idOf(owner), idOf(creator)].sort(),
    );
    expect(
      (
        await db
          .select({
            operation: receipts.operation,
            requestId: receipts.requestId,
          })
          .from(receipts)
          .where(eq(receipts.ownerId, workspaceId))
      )
        .map((r) => `${r.operation}:${r.requestId !== null}`)
        .sort(),
    ).toEqual([
      "add_agent_manager:true",
      "add_agent_manager:true",
      "remove_agent_manager:true",
    ]);
  });

  test("only a team manager names an additional team; an agent manager only takes one off (94S-837)", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const manager = await person(db, workspaceId, "owner");
    const lead = await person(db, workspaceId, "member");
    const agentId = await agent(workspaceId, idOf(owner));
    const team = await newTeam(owner);
    // The first one in becomes its manager.
    await member(owner, team.id, await person(db, workspaceId, "member"));
    await member(owner, team.id, lead);
    const roleReceiptId = randomUUID();
    await teams().setMemberRole({
      actor: acting(owner),
      receiptId: roleReceiptId,
      teamId: team.id,
      userId: idOf(lead),
      role: "manager",
    });
    const [roleReceipt] = await db
      .select()
      .from(receipts)
      .where(eq(receipts.id, roleReceiptId));
    expect(roleReceipt?.operation).toBe("set_team_member_role");
    expect(roleReceipt?.status).toBe("succeeded");
    expect(roleReceipt?.targetRef).toEqual({
      user_id: idOf(lead),
      workspace_id: workspaceId,
    });
    expect(roleReceipt?.actor).toMatchObject({ actor_user_id: idOf(owner) });
    const change = (
      by: Caller,
      subject: { kind: "user" | "team"; id: string },
      add = true,
    ) =>
      admins()[add ? "add" : "remove"]({
        actor: acting(by),
        receiptId: randomUUID(),
        agentId,
        subject,
      });
    const receiptCount = async () =>
      (
        await db
          .select({ id: receipts.id })
          .from(receipts)
          .where(eq(receipts.ownerId, workspaceId))
      ).length;
    const asTeam = { kind: "team", id: team.id } as const;

    // The agent's manager, even leading the team, does not lend it.
    await change(owner, { kind: "user", id: idOf(lead) });
    const before = await receiptCount();
    expect(await change(lead, asTeam)).toEqual({
      outcome: "team_not_allowed",
    });
    expect(await admins().list(workspaceId, agentId)).toMatchObject({
      teams: [],
    });
    expect(await receiptCount()).toBe(before);

    // An owner does, and the agent's manager takes it off again.
    expect(await change(manager, asTeam)).toMatchObject({ outcome: "added" });
    expect(await change(lead, asTeam, false)).toMatchObject({
      outcome: "removed",
    });
    expect(await admins().list(workspaceId, agentId)).toMatchObject({
      teams: [],
    });

    // The role is read in the transaction: an owner demoted after the
    // service's check, still an agent manager, cannot add and leaves no receipt.
    await change(owner, { kind: "user", id: idOf(manager) });
    await db
      .update(memberships)
      .set({ role: "member" })
      .where(eq(memberships.userId, idOf(manager)));
    const afterDemotion = await receiptCount();
    expect(await change(manager, asTeam)).toEqual({
      outcome: "team_not_allowed",
    });
    expect(await admins().list(workspaceId, agentId)).toMatchObject({
      teams: [],
    });
    expect(await receiptCount()).toBe(afterDemotion);
  });

  test("two owners removing each other at once: one wins, the other is refused", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    for (let round = 0; round < 5; round++) {
      const a = await person(db, workspaceId, "member");
      const b = await person(db, workspaceId, "member");
      const agentId = await agent(workspaceId, idOf(owner));
      const change = (by: Caller, who: Caller, add = true) =>
        admins()[add ? "add" : "remove"]({
          actor: acting(by),
          receiptId: randomUUID(),
          agentId,
          subject: { kind: "user", id: idOf(who) },
        });
      await change(owner, a);
      await change(owner, b);

      const outcomes = (
        await Promise.all([change(a, b, false), change(b, a, false)])
      ).map((r) => r.outcome);
      expect(outcomes.sort()).toEqual(["actor_inactive", "removed"]);
    }
  });

  test("a team manager issues and sees the agent's keys until they leave the team", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const managed = await person(db, workspaceId, "member");
    const agentId = await agent(workspaceId, idOf(owner));
    const team = await newTeam(owner);
    await member(owner, team.id, managed);
    await admins().add({
      actor: acting(owner),
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "team", id: team.id },
    });
    const keys = createPostgresWorkspaceKeyStore(db);
    const issue = () =>
      keys.issue({
        decision: allowOf({
          workspaceId,
          actorUserId: idOf(managed),
          action: "api_key.manage",
        }),
        principal: managed,
        id: randomUUID(),
        workspaceId,
        keyHash: new Uint8Array(32).map(() => Math.floor(Math.random() * 256)),
        kind: "agent",
        name: null,
        agentId,
        createdByUserId: idOf(managed),
        scopes: ["sessions:read"],
        expiresAt: null,
        receiptId: randomUUID(),
      });
    const visible = async () =>
      (
        await keys.list(
          workspaceId,
          { personalOf: idOf(managed) },
          { limit: 50 },
        )
      ).items.map((k) => k.id);

    const issued = await issue();
    if (issued.outcome !== "issued") throw new Error(issued.outcome);
    expect(await visible()).toEqual([issued.key.id]);

    await member(owner, team.id, managed, false);
    expect(await issue()).toEqual({ outcome: "outranked" });
    expect(await visible()).toEqual([]);
  });

  test("a member's key issue waits out a team delete instead of deadlocking it", async () => {
    const workspaceId = await workspace();
    const owner = await person(db, workspaceId, "owner");
    const managed = await person(db, workspaceId, "member");
    const agentId = await agent(workspaceId, idOf(owner));
    const team = await newTeam(owner);
    await member(owner, team.id, managed);
    await admins().add({
      actor: acting(owner),
      receiptId: randomUUID(),
      agentId,
      subject: { kind: "team", id: team.id },
    });

    // Replays the team delete's lock order by hand so the key issue is
    // known to be waiting between its two steps.
    const deleter = await pool.connect();
    try {
      await deleter.query("BEGIN");
      await deleter.query(
        "SELECT id FROM member_teams WHERE id = $1 FOR UPDATE",
        [team.id],
      );
      const issued = createPostgresWorkspaceKeyStore(db).issue({
        decision: allowOf({
          workspaceId,
          actorUserId: idOf(managed),
          action: "api_key.manage",
        }),
        principal: managed,
        id: randomUUID(),
        workspaceId,
        keyHash: new Uint8Array(32).map(() => Math.floor(Math.random() * 256)),
        kind: "agent",
        name: null,
        agentId,
        createdByUserId: idOf(managed),
        scopes: ["sessions:read"],
        expiresAt: null,
        receiptId: randomUUID(),
      });
      const waiting = async () =>
        (
          await pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          )
        ).rowCount;
      for (let i = 0; i < 100 && !(await waiting()); i++) {
        await Bun.sleep(20);
      }
      expect(await waiting()).toBeGreaterThan(0);
      await deleter.query("DELETE FROM agent_admin_teams WHERE team_id = $1", [
        team.id,
      ]);
      await deleter.query(
        "UPDATE member_teams SET archived_at = now() WHERE id = $1",
        [team.id],
      );
      await deleter.query("COMMIT");
      expect(await issued).toEqual({ outcome: "outranked" });
    } finally {
      deleter.release();
    }
  });
});
