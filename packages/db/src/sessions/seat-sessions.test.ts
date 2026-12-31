import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionViewer } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  deletedSources,
  executions,
  sessionShares,
  sessions,
  turns,
  users,
  workerLaunches,
} from "../schema.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { fixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";

const OWNER = randomUUID();
const alice = randomUUID();
const bob = randomUUID();
const viewer = (userId: string): SessionViewer => ({
  userId,
  apiKeyId: null,
  agentIds: [],
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let release: string;
let agent: { id: string; name: string; workspaceId: string };

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  await db.insert(users).values([
    { id: alice, email: "alice@example.invalid", displayName: "Alice" },
    { id: bob, email: "bob@example.invalid", displayName: "Bob" },
  ]);
  release = await fixtureRelease(db);
  const [row] = await db
    .select({
      id: agents.id,
      name: agents.name,
      workspaceId: agents.workspaceId,
    })
    .from(agentReleases)
    .innerJoin(agents, eq(agents.id, agentReleases.agentId))
    .where(eq(agentReleases.id, release));
  if (row === undefined) throw new Error("no agent for the release");
  agent = row;
});

afterAll(() => client.close());

/** A session whose worker took its slot `heldFor` seconds ago. */
async function seat(
  heldFor: number,
  options: {
    createdBy?: string;
    owner?: string;
    share?: "private" | "workspace";
    agentReleaseId?: string;
    released?: boolean;
  } = {},
) {
  const id = randomUUID();
  const ownerId = options.owner ?? OWNER;
  await db.insert(sessions).values({
    id,
    ownerId,
    workspaceId: agent.workspaceId,
    title: `title ${heldFor}`,
    repoUrl: "https://example.invalid/app.git",
    branch: "main",
    status: "running",
    createdByUserId: options.createdBy ?? null,
    ...(options.agentReleaseId === undefined
      ? {}
      : { agentReleaseId: options.agentReleaseId, ...sessionPinColumns() }),
  });
  await db.insert(sessionShares).values({
    sessionId: id,
    ownerId,
    workspaceId: agent.workspaceId,
    scope: options.share ?? "private",
  });
  const executionId = `exec-${id}`;
  await db.insert(executions).values({
    id: executionId,
    sessionId: id,
    backend: "local_docker",
    generation: 1,
    desiredState: "running",
    observedState: "running",
  });
  await db.insert(workerLaunches).values({
    executionId,
    generation: 1,
    backend: "local_docker",
    sessionId: id,
    slotReservedAt: sql`now() - make_interval(secs => ${heldFor})`,
    slotReleasedAt: options.released ? sql`now()` : null,
  });
  return id;
}

test("each person reads only the sessions they may, the slot held longest first", async () => {
  const reader = createPostgresUsageReader(db);
  const own = await seat(60, { createdBy: alice, agentReleaseId: release });
  const theirs = await seat(120, { createdBy: bob });
  // Shared with the workspace: no agent keeps it, so everyone reads it.
  const shared = await seat(30, { share: "workspace" });
  await seat(200, { createdBy: alice, owner: randomUUID() });
  await seat(300, { createdBy: alice, released: true });
  const hidden = await seat(400, { createdBy: alice });
  await seedSessionCleanup(db, {
    sessionId: hidden,
    workspaceId: agent.workspaceId,
    state: "deleted",
  });

  const forAlice = await reader.seatSessions(OWNER, viewer(alice));
  expect(forAlice).toEqual([
    {
      sessionId: own,
      title: "title 60",
      agent: { id: agent.id, name: agent.name },
      createdBy: { userId: alice, displayName: "Alice" },
      status: "running",
      state: "running",
      heldSince: expect.any(Date),
    },
    {
      sessionId: shared,
      title: "title 30",
      agent: null,
      createdBy: null,
      status: "running",
      state: "running",
      heldSince: expect.any(Date),
    },
  ]);
  const heldFor = Date.now() - Number(forAlice[0]?.heldSince);
  expect(heldFor).toBeGreaterThan(55_000);
  expect(heldFor).toBeLessThan(600_000);

  const forBob = await reader.seatSessions(OWNER, viewer(bob));
  expect(forBob.map((session) => session.sessionId)).toEqual([theirs, shared]);
});

test("names who sent the first turn after a takeover, and withholds a title whose message was deleted", async () => {
  const reader = createPostgresUsageReader(db);
  const source = { team_id: "T0SEAT", channel_id: "C0SEAT", ts: "7.0" };
  const id = await seat(900, { createdBy: bob });
  await db.insert(turns).values({
    sessionId: id,
    sequence: 1,
    message: "go",
    status: "running",
    actorId: alice,
    sources: { direct: [source], inherited: [] },
  });
  await db.insert(deletedSources).values({
    workspaceId: agent.workspaceId,
    teamId: source.team_id,
    channelId: source.channel_id,
    ts: source.ts,
    deletedAt: sql`now()`,
  });
  await db
    .update(sessions)
    .set({ titleSource: "derived" })
    .where(eq(sessions.id, id));
  const [first] = await reader.seatSessions(OWNER, viewer(bob));
  expect(first).toMatchObject({
    sessionId: id,
    title: null,
    createdBy: { userId: alice, displayName: "Alice" },
  });
});
