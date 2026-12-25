import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UsageNarrow } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  executions,
  memberTeams,
  sessions,
  workerLaunches,
} from "../schema.ts";
import { joinTeam, person } from "../testing/people.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "./usage-reader.ts";

const ws = randomUUID();
const elsewhere = randomUUID();
const search = randomUUID();
const billing = randomUUID();

let client: PGlite;
let db: Database;
let finder: Agent;
let indexer: Agent;
let biller: Agent;
let outsider: Agent;

type Agent = { id: string; releaseId: string };

async function agent(workspaceId: string, teamId?: string): Promise<Agent> {
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ id: agentReleases.agentId })
    .from(agentReleases)
    .where(eq(agentReleases.id, releaseId));
  if (!release) throw new Error("no agent for the release");
  if (teamId !== undefined)
    await db
      .update(agents)
      .set({ managingTeamId: teamId })
      .where(eq(agents.id, release.id));
  return { id: release.id, releaseId };
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  outsider = await agent(elsewhere);
  // Makes the workspace the two teams belong to.
  await agent(ws);
  await db.insert(memberTeams).values([
    { id: search, workspaceId: ws, name: "Search" },
    { id: billing, workspaceId: ws, name: "Billing" },
  ]);
  // A team with nobody in it cannot take an agent over.
  const admin = await person(db, ws, "admin");
  for (const team of [search, billing]) await joinTeam(db, admin, team, admin);
  finder = await agent(ws, search);
  indexer = await agent(ws, search);
  biller = await agent(ws, billing);
});
afterAll(() => client.close());

/** A session whose worker held its seat between two times; null is still held. */
async function seat(
  of: Agent | null,
  from: string,
  to: string | null,
  options: { runtime?: string | null; ownerId?: string } = {},
) {
  const id = randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: options.ownerId ?? ws,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    ...(of === null
      ? {}
      : { agentReleaseId: of.releaseId, ...sessionPinColumns() }),
  });
  const launch = {
    executionId: `exec-${id}`,
    sessionId: id,
    backend: "local_docker",
    generation: 1,
  };
  await db.insert(executions).values({
    id: launch.executionId,
    sessionId: id,
    backend: launch.backend,
    generation: launch.generation,
    desiredState: "running",
    observedState: "running",
  });
  await db.insert(workerLaunches).values({
    ...launch,
    runtime: options.runtime === undefined ? "standard" : options.runtime,
    slotReservedAt: new Date(from),
    slotReleasedAt: to === null ? null : new Date(to),
  });
}

const read = async (
  since: string,
  until: string | undefined,
  narrow: Omit<UsageNarrow, "ownerId"> = {},
) => {
  const { rows } = await createPostgresUsageReader(db).usageSeatTime(
    { ownerId: ws, ...narrow },
    {
      since: new Date(since),
      ...(until === undefined ? {} : { until: new Date(until) }),
    },
  );
  return rows.map((row) => [
    row.team?.name ?? null,
    row.runtime,
    row.agentCount,
    row.seatSeconds,
  ]);
};

test("seats add up per team and runtime, each cut at the period's ends", async () => {
  // Two agents of one team, one of them twice, and at another level.
  await seat(finder, "2026-10-05T01:00:00Z", "2026-10-05T02:00:00Z");
  await seat(finder, "2026-10-05T03:00:00Z", "2026-10-05T03:30:00Z");
  await seat(indexer, "2026-10-05T01:00:00Z", "2026-10-05T01:15:00Z");
  await seat(finder, "2026-10-05T05:00:00Z", "2026-10-05T05:10:00Z", {
    runtime: "highest",
  });
  // Taken the day before, and given back the day after.
  await seat(biller, "2026-10-04T23:00:00Z", "2026-10-05T00:20:00Z");
  await seat(biller, "2026-10-05T23:50:00Z", "2026-10-06T03:00:00Z");
  // A session of no agent, its launch from before the runtime was kept.
  await seat(null, "2026-10-05T01:00:00Z", "2026-10-05T01:02:00Z", {
    runtime: null,
  });
  // Only touching the period's ends, and another workspace's.
  await seat(biller, "2026-10-04T01:00:00Z", "2026-10-05T00:00:00Z");
  await seat(biller, "2026-10-06T00:00:00Z", "2026-10-06T01:00:00Z");
  await seat(outsider, "2026-10-05T01:00:00Z", "2026-10-05T09:00:00Z", {
    ownerId: elsewhere,
  });

  const day = ["2026-10-05T00:00:00Z", "2026-10-06T00:00:00Z"] as const;
  expect(await read(...day)).toEqual([
    ["Search", "standard", 2, 3600 + 1800 + 900],
    ["Billing", "standard", 1, 1200 + 600],
    ["Search", "highest", 1, 600],
    [null, "standard", 0, 120],
  ]);
  expect(await read(...day, { teamId: billing })).toEqual([
    ["Billing", "standard", 1, 1800],
  ]);
  expect(await read(...day, { agentId: indexer.id })).toEqual([
    ["Search", "standard", 1, 900],
  ]);
  expect(await read(...day, { teamId: billing, agentId: indexer.id })).toEqual(
    [],
  );
  expect(await read("2026-09-01T00:00:00Z", "2026-09-02T00:00:00Z")).toEqual(
    [],
  );
});

test("a seat still held counts up to now, never past it", async () => {
  const now = Date.now();
  const hour = 3_600_000;
  await seat(biller, new Date(now - hour).toISOString(), null, {
    runtime: "default",
  });
  const since = new Date(now - 2 * hour).toISOString();
  for (const until of [undefined, new Date(now + 5 * hour).toISOString()]) {
    const rows = await read(since, until);
    expect(rows).toEqual([["Billing", "default", 1, expect.any(Number)]]);
    const seconds = Number(rows[0]?.[3]);
    expect(seconds).toBeGreaterThanOrEqual(3600);
    expect(seconds).toBeLessThan(3700);
  }
});
