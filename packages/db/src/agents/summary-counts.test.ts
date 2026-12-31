import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionFleet,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agents,
  agentVersions,
  memberTeams,
  surfaceBindings,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { leavesWork } from "../testing/left-work.ts";
import { person } from "../testing/people.ts";
import {
  type RoutineWorld,
  routineInput,
  routineWorld,
} from "../testing/routines.ts";
import {
  makeFixtureRelease,
  releaseAgent,
  TEST_MODEL,
} from "../testing/spec-pins.ts";
import { agentSummaries } from "./agent-summaries.ts";

let client: PGlite;
let db: Database;
let world: RoutineWorld;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The world's workspace and Slack install, with an agent of its own: the
  // fixture agent's card has no capabilities, which a summary reads.
  const base = await routineWorld(db);
  const teamId = randomUUID();
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId: base.workspaceId,
    name: `managers-${teamId}`,
  });
  const agentId = randomUUID();
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId: base.workspaceId,
      managingTeamId: teamId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "bot",
    },
    { teamId },
  );
  await db.insert(agentVersions).values({
    id: randomUUID(),
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  world = { ...base, agentId };
}, 60_000);

afterEach(async () => {
  await client.close();
});

async function summaryOf(agentId = world.agentId, guest = false) {
  const viewer = await person(db, world.workspaceId, "owner");
  const summaries = await agentSummaries(db, world.workspaceId, [agentId], {
    userId: viewer.actor?.userId ?? "",
    apiKeyId: null,
    agentIds: [],
    ...(guest && { guest: { publicIn: [], dms: false } }),
  });
  return summaries.get(agentId);
}

const binding = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
  db.insert(surfaceBindings).values({
    id: randomUUID(),
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    surface: "slack",
    installationId: world.installationId,
    mode: "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    ...values,
  });

async function repositories(names: string[], switchOn: boolean) {
  await db.insert(agentGitHubSettings).values({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    repositories: names,
    features: {
      workflows: false,
      actions: false,
      checks: false,
      issues: false,
      review: false,
    },
    actionsAllow: [],
  });
  await db
    .update(agents)
    .set({ githubEnabled: switchOn })
    .where(eq(agents.id, world.agentId));
}

test("a draft tells the model its newest card names, and an older card without one tells null", async () => {
  expect((await summaryOf())?.draft_model).toBeNull();
  await db.insert(agentVersions).values({
    id: randomUUID(),
    agentId: world.agentId,
    versionNo: 2,
    card: { capabilities: { mcp: null }, model: "model-newest" },
    contentSha256: "b".repeat(64),
  });
  const summary = await summaryOf();
  expect(summary?.draft_model).toBe("model-newest");
  expect(summary?.settings_model).toBeNull();
});

test("an agent with nothing connected counts zero for each", async () => {
  const summary = await summaryOf();
  expect(summary?.connection_counts).toEqual({
    slack_channels: 0,
    github_repositories: 0,
  });
  expect(summary?.routine_count).toBe(0);
});

test("a session at rest with work running behind it counts by itself, and to no one who does not see it", async () => {
  const theirs = await person(db, world.workspaceId, "owner");
  const other = await person(db, world.workspaceId, "owner");
  const agentReleaseId = await makeFixtureRelease(db, {
    workspaceId: world.workspaceId,
    card: { capabilities: { mcp: null } },
  });
  const { agentId } = await releaseAgent(db, agentReleaseId);
  const begun = await createSessionUnitOfWorkWithoutSurface(
    db,
  ).acceptInputAtomic({
    principal: theirs,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    repository: "none",
    agentReleaseId,
    model: TEST_MODEL,
    message: "watch the build",
    shareScope: "private",
    limits: { storageLimitBytes: 1e15 },
  });
  if (begun.outcome !== "accepted") throw new Error(begun.outcome);
  await leavesWork(db, begun.response.session_id);
  const counts = async (viewer: typeof theirs) => {
    const seen = {
      userId: viewer.actor?.userId ?? "",
      apiKeyId: null,
      agentIds: [],
    };
    const read = [world.workspaceId, [agentId], seen] as const;
    const fleet = await createPostgresSessionFleet(db).agentFleet(...read);
    const summaries = await agentSummaries(db, ...read);
    return [
      fleet.get(agentId)?.backgroundCount,
      summaries.get(agentId)?.running_count,
    ];
  };
  expect(await counts(theirs)).toEqual([1, 0]);
  expect(await counts(other)).toEqual([0, 0]);
});

test("Slack channels count by the ready channel bindings: a DM, a channel waiting for approval and a revoked one do not", async () => {
  await binding({
    externalSurfaceId: "C0PUBLIC",
    surfaceKind: "public_channel",
    status: "ready",
  });
  await binding({
    externalSurfaceId: "C0PRIVATE",
    surfaceKind: "private_channel",
    status: "ready",
  });
  await binding({ surfaceKind: "dm", status: "ready" });
  await binding({
    externalSurfaceId: "C0WAITING",
    surfaceKind: "private_channel",
    status: "pending_approval",
  });
  await binding({
    externalSurfaceId: "C0REVOKED",
    surfaceKind: "public_channel",
    status: "revoked",
    revokedAt: new Date(),
  });
  expect((await summaryOf())?.connection_counts?.slack_channels).toBe(2);
});

test("repositories count while the GitHub switch is on, and none once it is off", async () => {
  await repositories(["app", "docs", "infra"], true);
  expect((await summaryOf())?.connection_counts?.github_repositories).toBe(3);
  await db
    .update(agents)
    .set({ githubEnabled: false })
    .where(eq(agents.id, world.agentId));
  expect((await summaryOf())?.connection_counts?.github_repositories).toBe(0);
});

test("an empty repository list counts zero with the switch on", async () => {
  await repositories([], true);
  expect((await summaryOf())?.connection_counts?.github_repositories).toBe(0);
});

test("routines count the agent's own that are not deleted", async () => {
  const store = createPostgresRoutineStore(db);
  await store.create(routineInput(world));
  await store.create(routineInput(world, { name: "second" }));
  const gone = await store.create(routineInput(world, { name: "gone" }));
  // A deleted routine stays as the record of its runs.
  await store.remove(gone.id);
  expect((await summaryOf())?.routine_count).toBe(2);
});

test("[보안] a guest's count leaves out a routine made of a package update", async () => {
  const store = createPostgresRoutineStore(db);
  await store.create(routineInput(world));
  await store.create(
    routineInput(world, {
      name: "second",
      toldUpdates: [
        { work_id: randomUUID(), channel_ids: [], told_words: true },
      ],
    }),
  );
  expect((await summaryOf())?.routine_count).toBe(2);
  expect((await summaryOf(world.agentId, true))?.routine_count).toBe(1);
});
