import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { listAgentsQuerySchema } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { agents, memberTeams } from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresAgentStore } from "./agents.ts";

// The agent list narrowed to a managing team, as the agent management list's
// team picker asks for it.
describe("agent list by managing team", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const elsewhere = randomUUID();
  let reader: { userId: string; keyAgentId: null };
  const teamOf = new Map<string, string>();
  const made: string[] = [];
  let foreign = "";

  async function agentWithTeam(workspaceId: string) {
    const releaseId = await makeFixtureRelease(db, { workspaceId });
    const [row] = await db
      .select({ id: agents.id, team: agents.managingTeamId })
      .from(agents)
      .where(eq(agents.activeReleaseId, releaseId));
    if (!row?.team) throw new Error("fixture agent missing");
    teamOf.set(row.id, row.team);
    return row.id;
  }

  const listed = async (query: Record<string, string>) =>
    (
      await createPostgresAgentStore(db).list(
        ws,
        listAgentsQuerySchema.parse({ limit: "50", ...query }),
        reader,
      )
    ).items.map((agent) => agent.id);

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    // The first and third on the workspace's fixture team, the second moved
    // to a team of its own.
    made.push(
      await agentWithTeam(ws),
      await agentWithTeam(ws),
      await agentWithTeam(ws),
    );
    const support = randomUUID();
    await db
      .insert(memberTeams)
      .values({ id: support, workspaceId: ws, name: "support" });
    // The move alone, without the manager rows a real hand-over brings: the
    // read is what is under test.
    await client.exec("SET session_replication_role = replica");
    await db
      .update(agents)
      .set({ managingTeamId: support })
      .where(eq(agents.id, made[1] as string));
    await client.exec("SET session_replication_role = origin");
    teamOf.set(made[1] as string, support);
    reader = { userId: idOf(await person(db, ws, "owner")), keyAgentId: null };
    foreign = await agentWithTeam(elsewhere);
  });
  afterAll(async () => {
    await client.close();
  });

  test("keeps the agents the team manages, and only those", async () => {
    const [first, second, third] = made as [string, string, string];
    expect(
      (
        await listed({
          managing_team_id: teamOf.get(first as string) as string,
        })
      ).sort(),
    ).toEqual([first, third].sort());
    expect(
      await listed({
        managing_team_id: teamOf.get(second as string) as string,
      }),
    ).toEqual([second]);
    expect((await listed({})).sort()).toEqual([...made].sort());
  });

  test("a team of no agent, or of another workspace, gives an empty page", async () => {
    expect(await listed({ managing_team_id: randomUUID() })).toEqual([]);
    expect(
      await listed({ managing_team_id: teamOf.get(foreign) as string }),
    ).toEqual([]);
  });

  test("a team id that is not a UUID is refused before the read", () => {
    expect(
      listAgentsQuerySchema.safeParse({ managing_team_id: "platform" }).success,
    ).toBe(false);
  });
});
