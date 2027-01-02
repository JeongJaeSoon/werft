import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { agentCardRequestSchema, agentDetailSchema } from "@werft-ai/contracts";
import {
  type AgentService,
  type Caller,
  createAgentService,
  createAuthorizationPolicy,
  type SessionCatalog,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDatabaseIdentityReader } from "../access-control/identity-reader.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agentReleases, agents, workspaces } from "../schema.ts";
import { joinTeam, newTeam, person } from "../testing/people.ts";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testSessionCatalog,
  testToolCatalogs,
} from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

// Each save of an agent's card takes a revision, so that the next one says
// whether it was made on that save, with a connection to run on or without.

let client: PGlite;
let db: Database;
let service: AgentService;
let owner: Caller;
let team: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  service = createAgentService({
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
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: "ws", name: "ws" });
  owner = await person(db, id, "owner");
  team = await newTeam(db, owner);
  await joinTeam(db, owner, team, owner);
});

afterEach(async () => {
  await client.close();
});

const card = (agents_md: string) =>
  agentCardRequestSchema.parse({
    agents_md,
    model: "claude-sonnet-5",
    capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
  });

for (const [named, connection] of [
  ["runs on a connection", { connection_id: TEST_CONNECTION_ID }],
  ["has no connection yet", {}],
] as const)
  test(`an agent that ${named}: of two saves made on one reading the later is refused, and one made on the first is kept`, async () => {
    const { agent } = await service.createAgent(owner, {
      slug: "helper",
      name: "helper",
      card: card("as made"),
      managing_team_id: team,
      ...connection,
    });
    const read = async () => {
      const detail = await service.getAgent(owner, agent.id);
      return {
        behavior_revision: detail.behavior_revision,
        activation_revision: detail.agent.activation_revision,
      };
    };
    const save = (
      text: string,
      expected_revisions: Awaited<ReturnType<typeof read>>,
    ) =>
      service.updateAgent(owner, agent.id, {
        card: card(text),
        expected_revisions,
      });
    const cards = async () =>
      (await service.getAgent(owner, agent.id)).versions.map(
        (version) => version.card.agents_md,
      );

    const began = await read();
    await save("the first", began);
    await expect(save("the later", began)).rejects.toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "settings_changed" },
    });
    expect([...(await cards())].sort()).toEqual(["as made", "the first"]);
    await save("made on the first", await read());
    expect(await cards()).toContain("made on the first");
  });

test("saved settings whose id is longer than any this build makes are named as unreadable, and the agent still opens", async () => {
  const { agent } = await service.createAgent(owner, {
    slug: "helper",
    name: "helper",
    card: card("as made"),
    managing_team_id: team,
    connection_id: TEST_CONNECTION_ID,
  });
  const [made] = await db.select().from(agentReleases);
  if (!made) throw new Error("no settings saved");
  const id = "f".repeat(300);
  await db.insert(agentReleases).values({ ...made, id });
  const detail = await service.getAgent(owner, agent.id);
  expect(detail.unreadable_settings).toEqual([
    { id, reason_code: "row_unreadable" },
  ]);
  expect(detail.settings_history.map((release) => release.id)).toEqual([
    made.id,
  ]);
  // What the route answers with, also once they are the agent's active ones.
  expect(agentDetailSchema.safeParse(detail).error).toBeUndefined();
  await db.update(agents).set({ activeReleaseId: id });
  const active = await service.getAgent(owner, agent.id);
  expect(active.agent.active_settings_id).toBe(id);
  expect(agentDetailSchema.safeParse(active).error).toBeUndefined();
});
