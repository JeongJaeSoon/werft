import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  relationHolds,
  TEAM_MEMBER_ROLE_VALUES,
  WORKSPACE_ROLE_VALUES,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, agents, memberships } from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { lockedHoldsAgent, readAgentStanding } from "./locked-relations.ts";
import {
  type AgentTeamNeed,
  agentRelationOf,
  agentRelationThrough,
  agentsHeldBy,
  hasAgentRelation,
  someoneHolds,
  teamRelationOf,
} from "./relations.ts";

/**
 * A person's relation to an agent is read as a SQL condition, as the strongest
 * one, and row by row under locks. On every way a person can stand to an agent
 * the three give the one answer written here.
 */

const NEEDS = ["manager", "team_member", "team_viewer"] as const;
const MANAGER = "manager";

type Team = {
  as: "managing" | "holding" | "added";
  role: string;
  archived?: true;
  left?: true;
};
type Scene = {
  named?: true;
  teams?: Team[];
  unpublished?: true;
  disabled?: "member" | "user";
  relation: AgentTeamNeed | null;
};

const SCENES: Record<string, Scene> = {
  "in no team": { relation: null },
  "named on it": { named: true, relation: "manager" },
  "named on an unpublished one": {
    named: true,
    unpublished: true,
    relation: "manager",
  },
  "manages its managing team": {
    teams: [{ as: "managing", role: MANAGER }],
    relation: "manager",
  },
  "in its managing team": {
    teams: [{ as: "managing", role: "member" }],
    relation: "team_member",
  },
  "in the managing team of an unpublished one": {
    teams: [{ as: "managing", role: "member" }],
    unpublished: true,
    relation: "team_member",
  },
  "left its managing team": {
    teams: [{ as: "managing", role: MANAGER, left: true }],
    relation: null,
  },
  "its managing team is archived": {
    teams: [{ as: "managing", role: MANAGER, archived: true }],
    relation: null,
  },
  "manages an added team": {
    teams: [{ as: "added", role: MANAGER }],
    relation: "manager",
  },
  "in an added team": {
    teams: [{ as: "added", role: "member" }],
    relation: "team_member",
  },
  "in an added team of an unpublished one": {
    teams: [{ as: "added", role: "member" }],
    unpublished: true,
    relation: "team_member",
  },
  "left an added team": {
    teams: [{ as: "added", role: "member", left: true }],
    relation: null,
  },
  "the added team is archived": {
    teams: [{ as: "added", role: "member", archived: true }],
    relation: null,
  },
  "manages the holding team": {
    teams: [{ as: "holding", role: MANAGER }],
    relation: "manager",
  },
  "manages the holding team of an unpublished one": {
    teams: [{ as: "holding", role: MANAGER }],
    unpublished: true,
    relation: "manager",
  },
  "in the holding team": {
    teams: [{ as: "holding", role: "member" }],
    relation: "team_viewer",
  },
  "in the holding team of an unpublished one": {
    teams: [{ as: "holding", role: "member" }],
    unpublished: true,
    relation: null,
  },
  "in the holding team, and manages an added one": {
    teams: [
      { as: "holding", role: "member" },
      { as: "added", role: MANAGER },
    ],
    relation: "manager",
  },
  "in the holding team, and the added one is archived": {
    teams: [
      { as: "holding", role: "member" },
      { as: "added", role: MANAGER, archived: true },
    ],
    relation: "team_viewer",
  },
  "named, but disabled in the workspace": {
    named: true,
    disabled: "member",
    relation: "manager",
  },
  "manages its managing team, but the account is disabled": {
    teams: [{ as: "managing", role: MANAGER }],
    disabled: "user",
    relation: "manager",
  },
};

let client: PGlite;
let db: Database;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 120_000);
afterAll(() => client.close());

/** The scene in a workspace of its own: only the person stands there. */
async function stage(scene: Scene) {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const userId = idOf(await person(db, workspaceId, "member"));
  const [release] = await db
    .select({ agentId: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  const agentId = release?.agentId ?? "";
  const newTeam = async (holds: boolean) => {
    const id = randomUUID();
    await db.execute(
      sql`INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES (${id}, ${workspaceId}, ${id}, ${holds})`,
    );
    return id;
  };
  const teams = scene.teams ?? [];
  const joined = await Promise.all(
    teams.map(async (team) => ({
      ...team,
      id: await newTeam(team.as === "holding"),
    })),
  );
  const managing =
    joined.find((team) => team.as !== "added")?.id ?? (await newTeam(false));
  // Triggers aside: what one of them refuses to write now is still read
  // where it is stored.
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx
      .update(agents)
      .set({ managingTeamId: managing, activeReleaseId: releaseId })
      .where(eq(agents.id, agentId));
    for (const team of joined) {
      await tx.execute(
        sql`INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES (${randomUUID()}, ${workspaceId}, ${team.id}, ${userId}, ${team.role})`,
      );
      if (team.as === "added") {
        await tx.execute(
          sql`INSERT INTO agent_admin_teams (workspace_id, agent_id, team_id) VALUES (${workspaceId}, ${agentId}, ${team.id})`,
        );
      }
    }
    if (scene.named) {
      await tx.execute(
        sql`INSERT INTO agent_admins (workspace_id, agent_id, user_id) VALUES (${workspaceId}, ${agentId}, ${userId})`,
      );
    }
    if (scene.unpublished) {
      await tx.execute(
        sql`UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = ${agentId}`,
      );
    }
    for (const team of joined) {
      if (team.left) {
        await tx.execute(
          sql`UPDATE member_team_members SET removed_at = now() WHERE team_id = ${team.id}`,
        );
      }
      if (team.archived) {
        await tx.execute(
          sql`UPDATE member_teams SET archived_at = now() WHERE id = ${team.id}`,
        );
      }
    }
    if (scene.disabled === "member") {
      await tx.execute(
        sql`UPDATE memberships SET disabled_at = now() WHERE user_id = ${userId}`,
      );
    }
    if (scene.disabled === "user") {
      await tx.execute(
        sql`UPDATE users SET disabled_at = now() WHERE id = ${userId}`,
      );
    }
  });
  return { workspaceId, agentId, userId, teamIds: joined.map(({ id }) => id) };
}

for (const [name, scene] of Object.entries(SCENES)) {
  test(`${name}: every reading says ${scene.relation}`, async () => {
    const { workspaceId, agentId, userId } = await stage(scene);
    const live = scene.disabled === undefined;
    const held = (needed: AgentTeamNeed) =>
      relationHolds("agent", scene.relation, needed);

    const [strongest] = await db
      .select({ relation: agentRelationOf(db, workspaceId, userId, agentId) })
      .from(sql`(SELECT 1) AS one`);
    expect(strongest?.relation).toBe(live ? scene.relation : null);

    const [agent] = await db
      .select({
        id: agents.id,
        managingTeamId: agents.managingTeamId,
        activeReleaseId: agents.activeReleaseId,
      })
      .from(agents)
      .where(eq(agents.id, agentId));
    if (!agent) throw new Error("the scene has no agent");
    for (const lock of [true, false]) {
      const { relation } = await db.transaction((tx) =>
        readAgentStanding(tx, { workspaceId, agent, userId, lock }),
      );
      expect(relation).toBe(scene.relation);
    }

    for (const needed of NEEDS) {
      const [row] = await db
        .select({
          one: hasAgentRelation(db, workspaceId, userId, agentId, needed),
          someone: someoneHolds(db, workspaceId, agentId, needed),
        })
        .from(sql`(SELECT 1) AS one`);
      expect(row).toEqual({
        one: held(needed),
        someone: live && held(needed),
      });
      expect(
        await db.transaction((tx) =>
          lockedHoldsAgent(
            tx as unknown as Database,
            { workspaceId, agentId, userId },
            needed,
          ),
        ),
      ).toBe(held(needed));
      const list = await agentsHeldBy(
        db,
        workspaceId,
        userId,
        [agentId],
        needed,
      );
      expect(list.has(agentId)).toBe(live && held(needed));
    }
  });
}

test("named on one agent, a person is no one to another", async () => {
  const { workspaceId, userId } = await stage({
    named: true,
    relation: "manager",
  });
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [other] = await db
    .select({
      id: agents.id,
      managingTeamId: agents.managingTeamId,
      activeReleaseId: agents.activeReleaseId,
    })
    .from(agents)
    .innerJoin(agentReleases, eq(agentReleases.agentId, agents.id))
    .where(eq(agentReleases.id, releaseId));
  if (!other) throw new Error("the scene has no other agent");
  const { relation } = await db.transaction((tx) =>
    readAgentStanding(tx, { workspaceId, agent: other, userId, lock: true }),
  );
  expect(relation).toBeNull();
  const [row] = await db
    .select({ relation: agentRelationOf(db, workspaceId, userId, other.id) })
    .from(sql`(SELECT 1) AS one`);
  expect(row?.relation).toBeNull();
});

test("an agent or a team of one workspace is asked about in it, not in another the person is in too", async () => {
  const { agentId, userId, teamIds } = await stage({
    named: true,
    teams: [{ as: "managing", role: MANAGER }],
    relation: "manager",
  });
  const elsewhere = await stage({ relation: null });
  const workspaceId = elsewhere.workspaceId;
  await db.insert(memberships).values({ workspaceId, userId, role: "member" });
  expect(
    await teamRelationOf(db, workspaceId, teamIds[0] ?? "", userId),
  ).toBeNull();
  expect(
    await db.transaction((tx) =>
      lockedHoldsAgent(
        tx as unknown as Database,
        { workspaceId, agentId, userId },
        "team_viewer",
      ),
    ),
  ).toBe(false);
});

test("a role nobody knows makes its holder nobody to the team's agents", () => {
  for (const role of ["lead", "admin", "owner", ""]) {
    expect(agentRelationThrough(role, "staffing", true)).toBeNull();
    expect(agentRelationThrough(role, "holding", true)).toBeNull();
  }
});

test("a person's relation to a team ends with their place, the team or their membership", async () => {
  const relationIn = async (scene: Omit<Scene, "relation">, away = false) => {
    const { workspaceId, userId, teamIds } = await stage({
      ...scene,
      relation: null,
    });
    return teamRelationOf(
      db,
      away ? randomUUID() : workspaceId,
      teamIds[0] ?? "",
      userId,
    );
  };
  const manager: Team = { as: "managing", role: MANAGER };
  expect(await relationIn({ teams: [manager] })).toBe("manager");
  expect(await relationIn({ teams: [{ ...manager, role: "member" }] })).toBe(
    "member",
  );
  expect(await relationIn({ teams: [{ ...manager, left: true }] })).toBeNull();
  expect(
    await relationIn({ teams: [{ ...manager, archived: true }] }),
  ).toBeNull();
  for (const disabled of ["member", "user"] as const) {
    expect(await relationIn({ teams: [manager], disabled })).toBeNull();
  }
  expect(await relationIn({ teams: [manager] }, true)).toBeNull();
});

test("the database takes the roles there are, and no other", async () => {
  const { rows } = await client.query<{ name: string; def: string }>(
    `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
     WHERE conname IN ('memberships_role_check', 'invites_role_check', 'member_team_members_role_check')`,
  );
  const taken = Object.fromEntries(
    rows.map(({ name, def }) => [
      name,
      [...def.matchAll(/'(\w+)'/g)].map(([, role]) => role).sort(),
    ]),
  );
  expect(taken).toEqual({
    memberships_role_check: [...WORKSPACE_ROLE_VALUES].sort(),
    invites_role_check: [...WORKSPACE_ROLE_VALUES].sort(),
    member_team_members_role_check: [...TEAM_MEMBER_ROLE_VALUES].sort(),
  });
});
