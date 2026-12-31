import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { agentCardRequestSchema } from "@werft-ai/contracts";
import {
  createAgentService,
  createAuthorizationPolicy,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, workspaces } from "../schema.ts";
import { joinTeam, newTeam, person } from "../testing/people.ts";
import {
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

let client: PGlite;

beforeAll(async () => {
  client = await migratedPGlite();
}, 120_000);
afterAll(() => client.close());

test("a new agent starts with memory off", async () => {
  const db = drizzle(client, { schema }) as unknown as Database;
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "ws", name: "ws" });
  const owner = await person(db, workspaceId, "owner");
  const team = await newTeam(db, owner);
  await joinTeam(db, owner, team, owner);
  const { agent } = await createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentStore(db),
    catalog: {
      ...testSessionCatalog(),
      tool_catalogs: testToolCatalogs(["Read"]),
    } as SessionCatalog,
    runtimes: TEST_RUNTIMES,
  }).createAgent(owner, {
    slug: "first",
    name: "first",
    card: agentCardRequestSchema.parse({
      role: "개발자",
      instructions: "Fix the build.",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
    }),
    managing_team_id: team,
  });
  expect(
    await db
      .select({ access: agents.memoryAccess })
      .from(agents)
      .where(eq(agents.id, agent.id)),
  ).toEqual([{ access: "off" }]);
});
