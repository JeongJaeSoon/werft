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
  memberTeams,
  users,
  workspaces,
} from "../schema.ts";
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

describe("every agent keeps an admin row", () => {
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

  async function team(): Promise<string> {
    const id = randomUUID();
    await db.insert(memberTeams).values({ id, workspaceId, name: id });
    return id;
  }

  async function agent(
    admins: { users?: Caller[]; teams?: string[] } = {},
    createdBy: Caller | null = null,
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(agents).values({
      id,
      workspaceId,
      managingTeamId: await team(),
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
      createdBy: createdBy ? idOf(createdBy) : null,
    });
    for (const user of admins.users ?? []) {
      await db
        .insert(agentAdmins)
        .values({ workspaceId, agentId: id, userId: idOf(user) });
    }
    for (const teamId of admins.teams ?? []) {
      await db
        .insert(agentAdminTeams)
        .values({ workspaceId, agentId: id, teamId });
    }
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

    const teamId = await team();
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

  test("the store answers last_admin before the database would, for a person and for a team", async () => {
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
        managerRoles: ["owner", "admin"],
      });

    const only = await person();
    const byPerson = await agent({ users: [only] });
    expect(await remove(byPerson, "user", idOf(only))).toEqual({
      outcome: "last_admin",
    });
    expect(await rowsOf(byPerson)).toEqual({ users: [idOf(only)], teams: [] });

    const teamId = await team();
    const byTeam = await agent({ teams: [teamId] });
    expect(await remove(byTeam, "team", teamId)).toEqual({
      outcome: "last_admin",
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

  test("the store refuses the last admin on its own, with the database trigger off", async () => {
    const owner = await person("owner");
    const only = await person();
    const agentId = await agent({ users: [only] });
    await client.exec(
      "ALTER TABLE agent_admins DISABLE TRIGGER agent_admins_keep_one",
    );
    try {
      expect(
        await createPostgresAgentAdminStore(db).remove({
          actor: { principal: owner, workspaceId, userId: idOf(owner) },
          receiptId: randomUUID(),
          agentId,
          subject: { kind: "user", id: idOf(only) },
          managerRoles: ["owner", "admin"],
        }),
      ).toEqual({ outcome: "last_admin" });
    } finally {
      await client.exec(
        "ALTER TABLE agent_admins ENABLE TRIGGER agent_admins_keep_one",
      );
    }
    expect(await rowsOf(agentId)).toEqual({ users: [idOf(only)], teams: [] });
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
});
