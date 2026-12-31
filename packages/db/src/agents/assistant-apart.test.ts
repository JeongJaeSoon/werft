import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { listAgentsQuerySchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentAdminStore } from "../access-control/agent-admins.ts";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { createPostgresManagingTeamStore } from "../index.ts";
import { oneRead } from "../one-read.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberships, users } from "../schema.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

const workspaceId = randomUUID();
const owner = randomUUID();
const member = randomUUID();
let client: PGlite;
let db: Database;
let assistant: string;
let agent: string;

const who = (userId: string) => ({ userId, keyAgentId: null });

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const agentOf = async (releaseId: string) => {
    const [row] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.activeReleaseId, releaseId));
    if (!row) throw new Error("fixture agent missing");
    return row.id;
  };
  agent = await agentOf(await makeFixtureRelease(db, { workspaceId }));
  assistant = await agentOf(
    await makeFixtureRelease(db, {
      workspaceId,
      assistant: true,
      card: { capabilities: { mcp: null } },
    }),
  );
  for (const [id, role] of [
    [owner, "owner"],
    [member, "member"],
  ] as const) {
    await db
      .insert(users)
      .values({ id, email: `${id}@example.test`, displayName: role });
    await db.insert(memberships).values({ workspaceId, userId: id, role });
  }
}, 60_000);

afterAll(() => client.close());

test("the assistant is in no list or count of agents, and is read by its id", async () => {
  const store = createPostgresAgentStore(db);
  const listed = await store.list(
    workspaceId,
    listAgentsQuerySchema.parse({}),
    who(owner),
  );
  expect(listed.items.map(({ id }) => id)).toEqual([agent]);
  expect((await store.count(workspaceId, who(owner))).all).toBe(1);
  for (const userId of [owner, member]) {
    const usable = await store.listUsable(workspaceId, who(userId), {
      after: null,
      size: 10,
    });
    expect(usable.map((row) => row.agent.id)).toEqual([agent]);
  }
  expect((await store.get(workspaceId, assistant))?.agent).toMatchObject({
    managing_team_id: null,
    managing_team_name: null,
    audience_teams: [],
    without_manager: false,
  });
});

test("[보안] the assistant is given no team, whoever asks", async () => {
  const teamId = await fixtureTeam(db, workspaceId);
  const store = createPostgresManagingTeamStore(db);
  const move = (agentId: string) =>
    store.preview({
      actor: { workspaceId, userId: owner },
      agentId,
      teamId,
    } as Parameters<typeof store.preview>[0]);
  expect((await move(assistant)).outcome).toBe("not_found");
  expect((await move(agent)).outcome).not.toBe("not_found");
});

test("the assistant is never without a manager to find, as it has none", async () => {
  const { items } = await createPostgresAgentAdminStore(db).listOwnerless(
    workspaceId,
    10,
  );
  expect(items.map((row) => row.agent.id)).toEqual([agent]);
});

test("everyone it is open to uses it, and no one manages it", async () => {
  const authority = createDatabaseAgentAuthority(db);
  for (const [userId, role] of [
    [owner, "owner"],
    [member, "member"],
  ] as const) {
    expect(await authority.relationTo(workspaceId, assistant, userId)).toBe(
      null,
    );
    expect(
      await authority.usageOf(workspaceId, assistant, { ...who(userId), role }),
    ).toMatchObject({
      allowed: true,
      relation: role === "owner" ? "team_member" : "member",
    });
  }
});

test("[보안] the assistant is among the agents of a person alone, asked one by one or together", async () => {
  const usable = (from: Database, userId: string | null) =>
    createDatabaseAgentAuthority(from).usableAgents?.(workspaceId, {
      userId,
      keyAgentId: null,
      role: userId === null ? null : "member",
    });
  const together = oneRead(db);
  for (const read of [
    [await usable(db, member), await usable(db, null)],
    await Promise.all([usable(together, member), usable(together, null)]),
  ]) {
    expect(read.map((ids) => ids?.includes(agent))).toEqual([true, true]);
    expect(read.map((ids) => ids?.includes(assistant))).toEqual([true, false]);
  }
});
