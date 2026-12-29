import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import { type Caller, callerFor } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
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
import { fixtureAgent, withAdminTeam } from "../testing/fixture-agent.ts";
import { createPostgresAgentAdminStore } from "./agent-admins.ts";

// An agent is made with a manager row. The managers of its managing team
// manage it whatever rows it has, so every one of them may go later.
describe("an agent is made with a manager row", () => {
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

  async function person(role: WorkspaceRole = "member"): Promise<Caller> {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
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

  async function agent(user: Caller, teams: string[] = []): Promise<string> {
    const id = randomUUID();
    const managingTeamId = await team();
    await db.transaction(async (tx) => {
      await tx.insert(agents).values({ ...agentValues(id), managingTeamId });
      await tx
        .insert(agentAdmins)
        .values({ workspaceId, agentId: id, userId: idOf(user) });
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

  test("its manager rows may all go, in the database and through the store", async () => {
    const owner = await person("owner");
    const only = await person();
    const bySql = await agent(only);
    await client.query("DELETE FROM agent_admins WHERE agent_id = $1", [bySql]);
    expect(await rowsOf(bySql)).toEqual({ users: [], teams: [] });

    const teamId = await team();
    const byStore = await agent(only, [teamId]);
    const store = createPostgresAgentAdminStore(db);
    const remove = (subject: { kind: "user" | "team"; id: string }) =>
      store.remove({
        actor: { principal: owner, workspaceId, userId: idOf(owner) },
        receiptId: randomUUID(),
        agentId: byStore,
        subject,
      });
    // Someone who is not a manager is unchanged.
    expect(
      await remove({ kind: "user", id: idOf(await person()) }),
    ).toMatchObject({ outcome: "unchanged" });
    for (const subject of [
      { kind: "user" as const, id: idOf(only) },
      { kind: "team" as const, id: teamId },
    ]) {
      expect(await remove(subject)).toMatchObject({ outcome: "removed" });
    }
    expect(await rowsOf(byStore)).toEqual({ users: [], teams: [] });
  });

  const MADE_BARE = /was made with no admin/;
  const agentRow = (id: string) => [id, workspaceId, `a-${id.slice(0, 8)}`];

  test("the database refuses an agent with no manager row at commit, and keeps no row", async () => {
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

  test("an agent passes with a person or team manager added later in the same transaction", async () => {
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

  test("the fixtures make an agent with a manager: a person given, or a team of its own", async () => {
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
    // An upsert that only updates an agent adds no additional team to it.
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
