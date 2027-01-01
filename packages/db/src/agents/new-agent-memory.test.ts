import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { agentCardRequestSchema, type MemoryAccess } from "@werft-ai/contracts";
import {
  createAgentService,
  createAuthorizationPolicy,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import { applyMigrations } from "../migrate.ts";
import { readMigrations } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agents,
  memoryFolders,
  memoryWorkspaceSettings,
  receipts,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { joinTeam, newTeam, person } from "../testing/people.ts";
import {
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";
import { agentMemoryAccessIn } from "./memory-access.ts";

let client: PGlite | undefined;

afterEach(async () => {
  await client?.close();
  client = undefined;
});

const over = (held: PGlite) => {
  client = held;
  return drizzle(held, { schema }) as unknown as Database;
};

async function peopleOf(db: Database) {
  const workspaceId = randomUUID();
  // In words of its own: the schema's names columns an older release lacks.
  await db.execute(
    sql`INSERT INTO workspaces (id, slug, name) VALUES (${workspaceId}::uuid, 'ws', 'ws')`,
  );
  const owner = await person(db, workspaceId, "owner");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, owner);
  return { workspaceId, owner, team };
}

/** Every agent's setting, by its slug. */
const settings = async (db: Database) =>
  Object.fromEntries(
    (
      await db
        .select({ slug: agents.slug, access: agents.memoryAccess })
        .from(agents)
    ).map(({ slug, access }) => [slug, access]),
  );

test("a new agent reads and writes memory unless it is made without, and starts with none", async () => {
  const db = over(await migratedPGlite());
  const { workspaceId, owner, team } = await peopleOf(db);
  const service = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentStore(db),
    catalog: {
      ...testSessionCatalog(),
      tool_catalogs: testToolCatalogs(["Read"]),
    } as SessionCatalog,
    runtimes: TEST_RUNTIMES,
  });
  const made = async (slug: string, memory_access?: MemoryAccess) => {
    const { agent } = await service.createAgent(owner, {
      slug,
      name: slug,
      card: agentCardRequestSchema.parse({
        role: "개발자",
        instructions: "Fix the build.",
        model: "claude-sonnet-5",
        capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
      }),
      managing_team_id: team,
      ...(memory_access && { memory_access }),
    });
    return agent.id;
  };
  const first = await made("first");
  // What another agent of the workspace knows is no other's to start with.
  await db.insert(memoryFolders).values({
    workspaceId,
    agentId: first,
    kind: "everyone",
    key: "everyone",
  });
  await db
    .insert(memoryWorkspaceSettings)
    .values({ workspaceId, accessCeiling: "read_only" });
  const second = await made("second");
  await made("none", "off");
  expect(await settings(db)).toEqual({
    first: "read_write",
    second: "read_write",
    none: "off",
  });
  expect(await agentMemoryAccessIn(db, workspaceId, second)).toEqual({
    memoryAccess: "read_write",
    ceiling: "read_only",
  });
  expect(
    await db.select({ of: memoryFolders.agentId }).from(memoryFolders),
  ).toEqual([{ of: first }]);
  expect(
    (
      await db
        .select({ access: sql`${receipts.result}->>'memory_access'` })
        .from(receipts)
        .where(eq(receipts.operation, "create_agent"))
    )
      .map(({ access }) => access)
      .sort(),
  ).toEqual(["off", "read_write", "read_write"]);
});

test("an upgrade leaves every agent's memory setting as it was", async () => {
  const migrations = readMigrations(
    join(import.meta.dir, "..", "..", "migrations"),
  );
  const at = migrations.findIndex(({ tag }) =>
    tag.endsWith("_session_removal_cause"),
  );
  expect(at).toBeGreaterThan(0);
  const db = over(new PGlite());
  await applyMigrations(db, migrations.slice(0, at));
  const { workspaceId, team } = await peopleOf(db);
  // As the release before made them: off unless someone turned it on.
  for (const [one, memoryAccess] of [
    undefined,
    "read_only",
    "read_write",
  ].entries()) {
    await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: team,
      slug: `agent-${one}`,
      name: "agent",
      ...(memoryAccess && { memoryAccess }),
    });
  }
  const before = await settings(db);
  expect(before).toEqual({
    "agent-0": "off",
    "agent-1": "read_only",
    "agent-2": "read_write",
  });
  await applyMigrations(db, migrations);
  expect(await settings(db)).toEqual(before);
});
