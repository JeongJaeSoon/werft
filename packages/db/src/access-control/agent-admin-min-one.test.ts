import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentAdmins,
  agentAdminTeams,
  agents,
  memberships,
  memberTeamMembers,
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
import { fixtureAgent, withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";

const MIGRATIONS = join(import.meta.dir, "..", "..", "migrations");
const REFUSED = /would be left with no admin/;

// The backfill of the migration that keeps every agent an admin, run again on
// rows made after it; found by name, so a renumbered migration still runs.
function backfillSql(): string {
  const name = readdirSync(MIGRATIONS).find((file) =>
    file.endsWith("_agent_admin_min_one.sql"),
  );
  if (!name) throw new Error("agent_admin_min_one migration missing");
  const text = readFileSync(join(MIGRATIONS, name), "utf8");
  const start = text.indexOf("DO $$");
  const end = text.indexOf("END $$;", start);
  if (start < 0 || end < 0) throw new Error("backfill block missing");
  return text.slice(start, end + "END $$;".length);
}

// Since the managing-team rule, only an agent of the holding team (migration
// 0243) keeps an admin row: any other agent's admins are its managing team's
// members. The agents below are the holding team's unless a test says not.
describe("an agent of the holding team keeps an admin row", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  });
  afterAll(async () => {
    await client.close();
  });

  async function person(
    role: WorkspaceRole = "member",
    disabled = false,
  ): Promise<Caller> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({
      workspaceId,
      userId,
      role,
      ...(disabled ? { disabledAt: new Date() } : {}),
    });
    return callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: workspaceId,
        role,
        scopes: [...scopesForRole(role)],
      },
      { kind: "web" },
      randomUUID(),
    );
  }
  const idOf = (caller: Caller) => caller.actor?.userId ?? "";

  async function team(holdsUnassigned = false): Promise<string> {
    const id = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id, workspaceId, name: id, holdsUnassigned });
    return id;
  }

  const inTeam = (teamId: string, who: Caller) => ({
    id: randomUUID(),
    workspaceId,
    teamId,
    userId: idOf(who),
  });

  /** A team with a live manager. */
  async function staffedTeam(): Promise<string> {
    const id = await team();
    await db
      .insert(memberTeamMembers)
      .values({ ...inTeam(id, await person()), role: "manager" });
    return id;
  }

  async function agent(
    admins: { users?: Caller[]; teams?: string[] } = {},
    createdBy: Caller | null = null,
    held = true,
  ): Promise<string> {
    const id = randomUUID();
    const values = {
      id,
      workspaceId,
      managingTeamId: await team(held),
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
      createdBy: createdBy ? idOf(createdBy) : null,
    };
    const users = admins.users ?? [];
    const teams = admins.teams ?? [];
    if (users.length === 0 && teams.length === 0) {
      // A row from before agents were made with an admin.
      await client.exec(
        "ALTER TABLE agents DISABLE TRIGGER agents_start_with_admin",
      );
      try {
        await db.insert(agents).values(values);
      } finally {
        await client.exec(
          "ALTER TABLE agents ENABLE TRIGGER agents_start_with_admin",
        );
      }
      return id;
    }
    await db.transaction(async (tx) => {
      await tx.insert(agents).values(values);
      for (const user of users) {
        await tx
          .insert(agentAdmins)
          .values({ workspaceId, agentId: id, userId: idOf(user) });
      }
      for (const teamId of teams) {
        await tx
          .insert(agentAdminTeams)
          .values({ workspaceId, agentId: id, teamId });
      }
    });
    return id;
  }

  const rowsOf = async (agentId: string) => ({
    users: (
      await db
        .select({ id: agentAdmins.userId })
        .from(agentAdmins)
        .where(eq(agentAdmins.agentId, agentId))
    ).map((row) => row.id),
    teams: (
      await db
        .select({ id: agentAdminTeams.teamId })
        .from(agentAdminTeams)
        .where(eq(agentAdminTeams.agentId, agentId))
    ).map((row) => row.id),
  });

  test("the database refuses deleting an agent's last person admin, and keeps the row", async () => {
    const only = await person();
    const agentId = await agent({ users: [only] });
    await expect(
      client.query("DELETE FROM agent_admins WHERE agent_id = $1", [agentId]),
    ).rejects.toThrow(REFUSED);
    expect(await rowsOf(agentId)).toEqual({ users: [idOf(only)], teams: [] });
  });

  test("the last admin team's row goes only with an archive of that team in the same transaction", async () => {
    const teamId = await team();
    const agentId = await agent({ teams: [teamId] });
    await expect(
      client.query(
        "DELETE FROM agent_admin_teams WHERE agent_id = $1 AND team_id = $2",
        [agentId, teamId],
      ),
    ).rejects.toThrow(REFUSED);
    expect(await rowsOf(agentId)).toEqual({ users: [], teams: [teamId] });

    await client.transaction(async (tx) => {
      await tx.query("DELETE FROM agent_admin_teams WHERE team_id = $1", [
        teamId,
      ]);
      await tx.query(
        "UPDATE member_teams SET archived_at = now() WHERE id = $1",
        [teamId],
      );
    });
    expect(await rowsOf(agentId)).toEqual({ users: [], teams: [] });
  });

  test("a team's archive lets its rows' deletes through, not a row moved to another agent", async () => {
    const teamId = await team();
    const from = await agent({ teams: [teamId] });
    const to = await agent({ teams: [await team()] });
    await expect(
      client.transaction(async (tx) => {
        await tx.query(
          "UPDATE member_teams SET archived_at = now() WHERE id = $1",
          [teamId],
        );
        await tx.query(
          "UPDATE agent_admin_teams SET agent_id = $2 WHERE agent_id = $1 AND team_id = $3",
          [from, to, teamId],
        );
      }),
    ).rejects.toThrow(REFUSED);
    expect(await rowsOf(from)).toEqual({ users: [], teams: [teamId] });
  });

  test("a team archived in an earlier transaction lets no row go, and a row kept on its agent passes", async () => {
    const earlier = await team();
    const byEarlier = await agent({ teams: [earlier] });
    // An earlier transaction's start; PGlite's clock can repeat within one.
    await client.query(
      "UPDATE member_teams SET archived_at = now() - interval '1 minute' WHERE id = $1",
      [earlier],
    );
    await expect(
      client.query("DELETE FROM agent_admin_teams WHERE team_id = $1", [
        earlier,
      ]),
    ).rejects.toThrow(REFUSED);
    expect(await rowsOf(byEarlier)).toEqual({ users: [], teams: [earlier] });

    const teamId = await team();
    const agentId = await agent({ teams: [teamId] });
    await client.transaction(async (tx) => {
      await tx.query(
        "UPDATE agent_admin_teams SET agent_id = agent_id WHERE team_id = $1",
        [teamId],
      );
      await tx.query("DELETE FROM agent_admin_teams WHERE team_id = $1", [
        teamId,
      ]);
      await tx.query(
        "UPDATE member_teams SET archived_at = now() WHERE id = $1",
        [teamId],
      );
    });
    expect(await rowsOf(agentId)).toEqual({ users: [], teams: [] });
  });

  test("checked at commit: a transaction may swap the last admin, and one of two may go", async () => {
    const first = await person();
    const second = await person();
    const agentId = await agent({ users: [first] });
    await client.transaction(async (tx) => {
      await tx.query("DELETE FROM agent_admins WHERE agent_id = $1", [agentId]);
      await tx.query(
        "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
        [workspaceId, agentId, idOf(second)],
      );
    });
    expect(await rowsOf(agentId)).toEqual({ users: [idOf(second)], teams: [] });

    const teamId = await staffedTeam();
    await db.insert(agentAdminTeams).values({ workspaceId, agentId, teamId });
    await client.query(
      "DELETE FROM agent_admins WHERE agent_id = $1 AND user_id = $2",
      [agentId, idOf(second)],
    );
    expect(await rowsOf(agentId)).toEqual({ users: [], teams: [teamId] });
  });

  test("a deleted agent's admin rows may go", async () => {
    const only = await person();
    const agentId = await agent({ users: [only] });
    await db
      .update(agents)
      .set({ deletedAt: new Date(), deletedBy: idOf(only), status: "archived" })
      .where(eq(agents.id, agentId));
    await client.query("DELETE FROM agent_admins WHERE agent_id = $1", [
      agentId,
    ]);
    expect(await rowsOf(agentId)).toEqual({ users: [], teams: [] });
  });

  test("the store answers last_manager before the database would, for a person and for a team", async () => {
    const owner = await person("owner");
    const store = createPostgresAgentAdminStore(db);
    const remove = (agentId: string, kind: "user" | "team", id: string) =>
      store.remove({
        actor: {
          principal: owner,
          workspaceId,
          userId: idOf(owner),
        },
        receiptId: randomUUID(),
        agentId,
        subject: { kind, id },
      });

    const only = await person();
    const byPerson = await agent({ users: [only] });
    expect(await remove(byPerson, "user", idOf(only))).toEqual({
      outcome: "last_manager",
    });
    expect(await rowsOf(byPerson)).toEqual({ users: [idOf(only)], teams: [] });

    const teamId = await staffedTeam();
    const byTeam = await agent({ teams: [teamId] });
    expect(await remove(byTeam, "team", teamId)).toEqual({
      outcome: "last_manager",
    });
    expect(await rowsOf(byTeam)).toEqual({ users: [], teams: [teamId] });

    // Someone who is not an admin is still unchanged, not refused.
    const stranger = await person();
    expect(await remove(byPerson, "user", idOf(stranger))).toMatchObject({
      outcome: "unchanged",
    });

    // With a second admin, either goes.
    await db
      .insert(agentAdminTeams)
      .values({ workspaceId, agentId: byPerson, teamId });
    expect(await remove(byPerson, "user", idOf(only))).toMatchObject({
      outcome: "removed",
    });
    expect(await rowsOf(byPerson)).toEqual({ users: [], teams: [teamId] });
  });

  test("who is disabled holds no place: the last live one stays, by the trigger and by the store", async () => {
    const owner = await person("owner");
    const store = createPostgresAgentAdminStore(db);
    const live = await person();
    const gone = await person("member", true);
    const remove = (agentId: string, kind: "user" | "team", id: string) =>
      store
        .remove({
          actor: { principal: owner, workspaceId, userId: idOf(owner) },
          receiptId: randomUUID(),
          agentId,
          subject: { kind, id },
        })
        .then(({ outcome }) => outcome);
    const sqlRemove = (agentId: string, who: Caller) =>
      client.query(
        "DELETE FROM agent_admins WHERE agent_id = $1 AND user_id = $2",
        [agentId, idOf(who)],
      );

    const agentId = await agent({ users: [live, gone] });
    await expect(sqlRemove(agentId, live)).rejects.toThrow(REFUSED);
    expect(await remove(agentId, "user", idOf(live))).toBe("last_manager");
    expect((await rowsOf(agentId)).users.sort()).toEqual(
      [idOf(live), idOf(gone)].sort(),
    );
    // The disabled one goes, and with nobody live left the rows may move.
    expect(await remove(agentId, "user", idOf(gone))).toBe("removed");
    const nobody = await agent({
      users: [gone, await person("member", true)],
    });
    expect(await remove(nobody, "user", idOf(gone))).toBe("removed");

    // A team counts by its live managers, not by its members or its row.
    const staffed = await team();
    const manager = await person();
    await db.insert(memberTeamMembers).values([
      { ...inTeam(staffed, manager), role: "manager" },
      { ...inTeam(staffed, live), role: "member" },
    ]);
    const byTeam = await agent({ teams: [staffed, await team()] });
    await expect(
      client.query(
        "DELETE FROM agent_admin_teams WHERE agent_id = $1 AND team_id = $2",
        [byTeam, staffed],
      ),
    ).rejects.toThrow(REFUSED);
    expect(await remove(byTeam, "team", staffed)).toBe("last_manager");

    // Where the holding team has a live manager of its own, they manage it.
    const [row] = await db
      .select({ team: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.id, byTeam));
    await db.insert(memberTeamMembers).values({
      ...inTeam(row?.team ?? "", await person()),
      role: "manager",
    });
    expect(await remove(byTeam, "team", staffed)).toBe("removed");
  });

  test("any other agent's admin rows may all go, in the database and through the store", async () => {
    const owner = await person("owner");
    const only = await person();
    const bySql = await agent({ users: [only] }, null, false);
    await client.query("DELETE FROM agent_admins WHERE agent_id = $1", [bySql]);
    expect(await rowsOf(bySql)).toEqual({ users: [], teams: [] });

    const teamId = await team();
    const byStore = await agent(
      { users: [only], teams: [teamId] },
      null,
      false,
    );
    const store = createPostgresAgentAdminStore(db);
    for (const subject of [
      { kind: "user" as const, id: idOf(only) },
      { kind: "team" as const, id: teamId },
    ]) {
      expect(
        await store.remove({
          actor: { principal: owner, workspaceId, userId: idOf(owner) },
          receiptId: randomUUID(),
          agentId: byStore,
          subject,
        }),
      ).toMatchObject({ outcome: "removed" });
    }
    expect(await rowsOf(byStore)).toEqual({ users: [], teams: [] });
  });

  test("the store refuses the last admin on its own, with the database trigger off", async () => {
    const owner = await person("owner");
    const only = await person();
    const agentId = await agent({ users: [only] });
    // Another row is left, of someone disabled.
    const lapsed = await agent({ users: [only, await person("member", true)] });
    await client.exec(
      "ALTER TABLE agent_admins DISABLE TRIGGER agent_admins_keep_one",
    );
    try {
      for (const id of [agentId, lapsed]) {
        expect(
          await createPostgresAgentAdminStore(db).remove({
            actor: { principal: owner, workspaceId, userId: idOf(owner) },
            receiptId: randomUUID(),
            agentId: id,
            subject: { kind: "user", id: idOf(only) },
          }),
        ).toEqual({ outcome: "last_manager" });
      }
    } finally {
      await client.exec(
        "ALTER TABLE agent_admins ENABLE TRIGGER agent_admins_keep_one",
      );
    }
    expect(await rowsOf(agentId)).toEqual({ users: [idOf(only)], teams: [] });
    expect((await rowsOf(lapsed)).users).toContain(idOf(only));
  });

  test("the backfill names a live creator of an agent with no admin row, and no one else", async () => {
    const creator = await person();
    const left = await person("member", true);
    const keeper = await person();
    const teamId = await team();

    const filled = await agent({}, creator);
    const leftBehind = await agent({}, left);
    const noCreator = await agent({}, null);
    const deleted = await agent({}, creator);
    await db
      .update(agents)
      .set({
        deletedAt: new Date(),
        deletedBy: idOf(creator),
        status: "archived",
      })
      .where(eq(agents.id, deleted));
    const byTeam = await agent({ teams: [teamId] }, creator);
    const byOther = await agent({ users: [keeper] }, creator);

    const since = new Date("2026-01-01T00:00:00Z");
    await db
      .update(agents)
      .set({ ownerlessSince: since })
      .where(inArray(agents.id, [filled, leftBehind]));

    await client.exec(backfillSql());

    expect(await rowsOf(filled)).toEqual({ users: [idOf(creator)], teams: [] });
    expect(await rowsOf(leftBehind)).toEqual({ users: [], teams: [] });
    expect(await rowsOf(noCreator)).toEqual({ users: [], teams: [] });
    expect(await rowsOf(deleted)).toEqual({ users: [], teams: [] });
    expect(await rowsOf(byTeam)).toEqual({ users: [], teams: [teamId] });
    expect(await rowsOf(byOther)).toEqual({ users: [idOf(keeper)], teams: [] });
    const [row] = await db
      .select({ createdBy: agentAdmins.createdBy })
      .from(agentAdmins)
      .where(
        and(
          eq(agentAdmins.agentId, filled),
          eq(agentAdmins.userId, idOf(creator)),
        ),
      );
    expect(row?.createdBy).toBe(idOf(creator));
    const marks = await db
      .select({ id: agents.id, since: agents.ownerlessSince })
      .from(agents)
      .where(inArray(agents.id, [filled, leftBehind]));
    expect(Object.fromEntries(marks.map((m) => [m.id, m.since]))).toEqual({
      [filled]: null,
      [leftBehind]: since,
    });
  });

  const MADE_BARE = /was made with no admin/;
  const agentRow = (id: string) => [id, workspaceId, `a-${id.slice(0, 8)}`];

  test("the database refuses an agent with no admin row at commit, and keeps no row", async () => {
    const managingTeamId = await team();
    const id = randomUUID();
    await expect(
      client.query(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
        [...agentRow(id), managingTeamId],
      ),
    ).rejects.toThrow(MADE_BARE);
    expect(
      await db.select({ id: agents.id }).from(agents).where(eq(agents.id, id)),
    ).toEqual([]);
  });

  test("a temporary table named agents does not stand in for the real one", async () => {
    const managingTeamId = await team();
    const id = randomUUID();
    await expect(
      client.transaction(async (tx) => {
        await tx.query(
          "CREATE TEMP TABLE agents (id uuid, deleted_at timestamptz) ON COMMIT DROP",
        );
        await tx.query(
          "INSERT INTO public.agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
          [...agentRow(id), managingTeamId],
        );
      }),
    ).rejects.toThrow(MADE_BARE);
    expect(
      await db.select({ id: agents.id }).from(agents).where(eq(agents.id, id)),
    ).toEqual([]);
  });

  test("an agent passes with a person or team admin added later in the same transaction", async () => {
    const managingTeamId = await team();
    const only = await person();
    const byPerson = randomUUID();
    const byTeam = randomUUID();
    const teamId = await team();
    await client.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
        [...agentRow(byPerson), managingTeamId],
      );
      await tx.query(
        "INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES ($1, $2, $3)",
        [workspaceId, byPerson, idOf(only)],
      );
      await tx.query(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
        [...agentRow(byTeam), managingTeamId],
      );
      await tx.query(
        "INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES ($1, $2, $3)",
        [workspaceId, byTeam, teamId],
      );
    });
    expect(await rowsOf(byPerson)).toEqual({ users: [idOf(only)], teams: [] });
    expect(await rowsOf(byTeam)).toEqual({ users: [], teams: [teamId] });
  });

  test("the fixtures make an agent with an admin: a person given, or a team of its own", async () => {
    const only = await person();
    const managingTeamId = await team();
    const byPerson = randomUUID();
    await fixtureAgent(
      db,
      { ...agentValues(byPerson), managingTeamId },
      { userId: idOf(only) },
    );
    expect(await rowsOf(byPerson)).toEqual({ users: [idOf(only)], teams: [] });

    const byDefault = await fixtureAgent(db, {
      ...agentValues(randomUUID()),
      managingTeamId,
    });
    const viaSql = randomUUID();
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4)",
      ),
      [...agentRow(viaSql), managingTeamId],
    );
    // An upsert that only updates an agent adds no admin team to it.
    for (const agentId of [viaSql, byPerson]) {
      await client.query(
        withAdminTeam(
          "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, $3, 'agent', $4) ON CONFLICT (id) DO UPDATE SET name = 'renamed'",
        ),
        [...agentRow(agentId), managingTeamId],
      );
    }
    expect(await rowsOf(byPerson)).toEqual({ users: [idOf(only)], teams: [] });
    for (const agentId of [byDefault, viaSql]) {
      const rows = await rowsOf(agentId);
      expect(rows.users).toEqual([]);
      expect(rows.teams).toHaveLength(1);
    }
  });

  const agentValues = (id: string) => ({
    id,
    workspaceId,
    slug: `a-${id.slice(0, 8)}`,
    name: "agent",
  });
});
