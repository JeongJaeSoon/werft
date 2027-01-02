import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { EnvironmentScreenStore } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type PackagesWorld,
  packagesRepository,
  packagesSession,
  packagesWorld,
} from "../testing/package-sessions.ts";
import {
  createPostgresEnvironmentPlanStore,
  createPostgresEnvironmentScreenStore,
} from "./index.ts";

let client: PGlite;
let db: Database;
let store: EnvironmentScreenStore;
let world: PackagesWorld;
let repositoryId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  store = createPostgresEnvironmentScreenStore(db);
});
afterAll(() => client.close());

beforeEach(async () => {
  world = await packagesWorld(db);
  repositoryId = await packagesRepository(db, `app-${randomUUID()}`);
  await db
    .update(schema.agents)
    .set({ githubEnabled: true })
    .where(eq(schema.agents.id, world.agentId));
  await db.insert(schema.agentGitHubSettings).values({
    agentId: world.agentId,
    workspaceId: world.workspaceId,
    repositories: [repositoryId],
    features: {} as never,
    actionsAllow: [],
  });
  await createPostgresEnvironmentPlanStore(db).track();
});

const key = () => ({ workspaceId: world.workspaceId, repositoryId });
const read = async (agentId?: string) =>
  store.list({
    workspaceId: world.workspaceId,
    viewer: world.viewer,
    minReleaseAgeDays: 7,
    agentId,
  });
const session = async () => (await read())[0]?.session ?? null;

test("an agent's list has its own repositories alone", async () => {
  const theirs = async (agentId: string) =>
    (await read(agentId)).map((row) => row.repositoryId);
  expect(await theirs(world.agentId)).toEqual([repositoryId]);
  expect(await theirs(randomUUID())).toEqual([]);
});

test("one start holds it, and lets go with its session", async () => {
  expect(await store.hold(key())).toBe(true);
  expect(await store.hold(key())).toBe(false);
  const { sessionId } = await packagesSession(db, world, { seen: true });
  await store.release(key(), sessionId);
  expect(await session()).toMatchObject({
    sessionId,
    seen: true,
    pullRequest: null,
  });
  // One that failed to start leaves the session before it.
  expect(await store.hold(key())).toBe(true);
  await store.release(key(), null);
  expect(await session()).toMatchObject({ sessionId });
});

test("the session asked is shown while it works or its pull request is open", async () => {
  const { sessionId } = await packagesSession(db, world, { seen: true });
  await store.release(key(), sessionId);
  await db
    .update(schema.sessions)
    .set({ status: "idle" })
    .where(eq(schema.sessions.id, sessionId));
  expect(await session()).toBeNull();
  await db.insert(schema.sessionOutcomes).values({
    id: randomUUID(),
    ownerId: world.workspaceId,
    sessionId,
    type: "github_pull_request",
    url: "https://github.com/acme/app/pull/12",
    repositoryId,
    externalId: "12",
    state: "open",
    stateChangedAt: new Date(),
    metadata: { head: "setup" },
  });
  expect((await session())?.pullRequest).toEqual({
    number: 12,
    url: "https://github.com/acme/app/pull/12",
    branch: "setup",
  });
  await db
    .update(schema.sessionOutcomes)
    .set({ state: "merged", mergedAt: new Date() })
    .where(eq(schema.sessionOutcomes.sessionId, sessionId));
  expect(await session()).toBeNull();
});

test("a session the viewer does not see is marked so", async () => {
  const { sessionId } = await packagesSession(db, world, { seen: false });
  await store.release(key(), sessionId);
  expect(await session()).toMatchObject({ seen: false });
});

test("asked for again, it is due from then", async () => {
  await store.again(key());
  expect((await read())[0]?.askedAt).toBeInstanceOf(Date);
});
