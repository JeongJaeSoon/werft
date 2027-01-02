import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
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
import { idOf, person } from "../testing/people.ts";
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

test("an agent's shell is blocked only where its settings say so", async () => {
  const blocked = async (builtinTools: Record<string, string>) => {
    await db
      .update(schema.agents)
      .set({ builtinTools })
      .where(eq(schema.agents.id, world.agentId));
    return store.shellBlocked([world.agentId, randomUUID()]);
  };
  expect(await blocked({})).toEqual([]);
  expect(await blocked({ shell: "ask", web: "block" })).toEqual([]);
  expect(await blocked({ shell: "block" })).toEqual([world.agentId]);
});

test("one whose registered branch was just changed stays in the list, with nothing known of it yet", async () => {
  const plans = createPostgresEnvironmentPlanStore(db);
  await plans.savePlan(key(), {
    branch: "main",
    commitSha: "c1",
    plan: { commands: ["bun install"], hash: "h" } as never,
  });
  const plan = async () =>
    (await read(world.agentId)).map((row) => row.plan?.hash ?? null);
  expect(await plan()).toEqual(["h"]);
  await db
    .update(schema.catalogRepositories)
    .set({ branch: "next" })
    .where(eq(schema.catalogRepositories.id, repositoryId));
  expect(await plan()).toEqual([null]);
});

test("an agent of it that takes public packages is known of", async () => {
  const packages = [];
  for (const packagesEnabled of [false, true]) {
    await db
      .update(schema.agents)
      .set({ packagesEnabled })
      .where(eq(schema.agents.id, world.agentId));
    packages.push((await read())[0]?.packages);
  }
  expect(packages).toEqual([false, true]);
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

/** A session asked for the setup, at its first turn. */
async function asking(over: { seen?: boolean } = {}) {
  const { sessionId, attemptId } = await packagesSession(db, world, {
    seen: over.seen ?? true,
  });
  await store.release(key(), sessionId);
  const turn = async (sequence: number, set: Partial<Turn>) => {
    const [row] = await db
      .insert(schema.turns)
      .values({ sessionId, sequence, message: "", status: "queued", ...set })
      .onConflictDoUpdate({
        target: [schema.turns.sessionId, schema.turns.sequence],
        set,
      })
      .returning({ id: schema.turns.id });
    return row?.id as number;
  };
  return {
    sessionId,
    turn,
    ended: (sequence = 1) =>
      turn(sequence, { status: "completed", endedAt: new Date() }),
    set: (set: Partial<typeof schema.sessions.$inferInsert>) =>
      db
        .update(schema.sessions)
        .set(set)
        .where(eq(schema.sessions.id, sessionId)),
    async asks(hoursAgo: number, over: Partial<Request> = {}) {
      const turnId = await turn(1, { status: "needs_input" });
      await db.insert(schema.pendingRequests).values({
        requestId: randomUUID(),
        sessionId,
        turnId,
        attemptId,
        kind: "question",
        payload: {},
        inputHash: "a".repeat(64),
        createdAt: hours(hoursAgo),
        expiresAt: hours(-1),
        ...over,
      });
    },
    answered: () =>
      db
        .update(schema.pendingRequests)
        .set({ resolvedAt: new Date(), answeredAt: new Date() })
        .where(eq(schema.pendingRequests.sessionId, sessionId)),
    opens: (number: number, over: Partial<Outcome> = {}) =>
      db.insert(schema.sessionOutcomes).values({
        id: randomUUID(),
        ownerId: world.workspaceId,
        sessionId,
        type: "github_pull_request",
        url: `https://github.com/acme/app/pull/${number}`,
        repositoryId,
        externalId: String(number),
        state: "open",
        stateChangedAt: new Date(),
        metadata: { head: "setup", base: "main", changes_environment: true },
        ...over,
      }),
  };
}
type Turn = typeof schema.turns.$inferInsert;
type Request = typeof schema.pendingRequests.$inferInsert;
type Outcome = typeof schema.sessionOutcomes.$inferInsert;
const hours = (ago: number) => new Date(Date.now() - ago * 3_600_000);
/** The session shown, and the number of its pull request. */
const shown = async () => {
  const one = await session();
  return one && [one.sessionId, one.pullRequest?.number ?? null];
};

describe("the session asked for the setup", () => {
  test("is shown while it works, and then while its pull request is open", async () => {
    const one = await asking();
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.turn(1, { status: "running" });
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.ended();
    expect(await shown()).toBeNull();
    await one.opens(12);
    expect((await session())?.pullRequest).toEqual({
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      branch: "setup",
    });
    await db
      .update(schema.sessionOutcomes)
      .set({ state: "merged", mergedAt: new Date() })
      .where(eq(schema.sessionOutcomes.sessionId, one.sessionId));
    expect(await shown()).toBeNull();
  });

  test("is at it in a turn that carries it on, and not in what it is given after", async () => {
    const one = await asking();
    await one.ended();
    await one.turn(2, { status: "running" });
    expect(await shown()).toBeNull();
    await one.asks(0);
    await one.ended();
    const second = await one.turn(2, { status: "needs_input" });
    await db.update(schema.pendingRequests).set({ turnId: second });
    expect(await shown()).toBeNull();
    await one.turn(2, { askedSequence: 1 });
    expect(await shown()).toEqual([one.sessionId, null]);
  });

  test("proposes with its pull request whichever turn opened it", async () => {
    const one = await asking();
    await one.turn(1, { status: "interrupted", startedAt: hours(3) });
    await one.turn(2, { status: "completed", startedAt: hours(2) });
    await one.turn(3, { status: "running", askedSequence: 1 });
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.opens(13);
    expect(await shown()).toEqual([one.sessionId, 13]);
    await one.turn(3, { status: "completed" });
    expect(await shown()).toEqual([one.sessionId, 13]);
    await one.turn(4, { status: "running" });
    await one.opens(14, { createdAt: hours(-1) });
    expect(await shown()).toEqual([one.sessionId, 14]);
  });

  test("proposes nothing with one that leaves the setup as it is", async () => {
    const one = await asking();
    await one.ended();
    const metadata = {
      head: "other",
      base: "main",
      changes_environment: false,
    };
    await one.opens(13, { metadata });
    expect(await shown()).toBeNull();
    await one.opens(14, { createdAt: hours(1) });
    expect(await shown()).toEqual([one.sessionId, 14]);
  });

  test("proposes only with one that goes to the registered branch, as it goes now", async () => {
    const one = await asking();
    const goes = (base: string, changes?: boolean) =>
      db.update(schema.sessionOutcomes).set({
        metadata: { head: "setup", base, changes_environment: changes },
      });
    await one.opens(13);
    await goes("develop", true);
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.ended();
    expect(await shown()).toBeNull();
    await goes("develop");
    expect(await shown()).toBeNull();
    await goes("main", true);
    expect(await shown()).toEqual([one.sessionId, 13]);
    await db
      .update(schema.catalogRepositories)
      .set({ branch: "next" })
      .where(eq(schema.catalogRepositories.id, repositoryId));
    expect(await shown()).toBeNull();
  });

  test("is still being looked for while it is not known what its pull request changes", async () => {
    const one = await asking();
    await one.ended();
    await one.opens(13, { metadata: { head: "setup", base: "main" } });
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.set({ admissionState: "paused", pauseReason: "awaiting_input" });
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.set({ admissionState: "active", pauseReason: null });
    // One that proposes is shown before one that may.
    const before = await asking();
    await before.ended();
    await before.opens(12, { createdAt: hours(1) });
    expect(await shown()).toEqual([before.sessionId, 12]);
  });

  test("lets go of one never known once it ends, is stopped or deleted, or a day passed", async () => {
    const one = await asking();
    await one.ended();
    await one.opens(13, { metadata: { head: "setup", base: "main" } });
    for (const admissionState of ["closed", "stopped", "paused"] as const) {
      await one.set({ admissionState });
      expect([admissionState, await shown()]).toEqual([admissionState, null]);
    }
    await one.set({ admissionState: "active" });
    const made = (createdAt: Date) =>
      db.update(schema.sessionOutcomes).set({ createdAt });
    await made(hours(25));
    expect(await shown()).toBeNull();
    await made(hours(23));
    expect(await shown()).toEqual([one.sessionId, null]);
    await db.insert(schema.hiddenSessions).values({
      sessionId: one.sessionId,
      hiddenId: randomUUID(),
      relation: "own",
    });
    expect(await shown()).toBeNull();
  });

  test("is known as asked about its own repository alone", async () => {
    const { sessionId } = await asking();
    const asked = (session: string, repository: string) =>
      store.asked({ sessionId: session, repositoryId: repository });
    expect(await asked(sessionId, repositoryId)).toBe(true);
    expect(await asked(sessionId, "another")).toBe(false);
    expect(await asked(randomUUID(), repositoryId)).toBe(false);
  });

  test("lets go once it is stopped, whoever stopped it, and once it is deleted", async () => {
    const one = await asking();
    for (const admissionState of ["pausing", "paused", "stopped"] as const) {
      await one.set({ admissionState });
      expect([admissionState, await shown()]).toEqual([admissionState, null]);
    }
    await one.set({ admissionState: "paused", pauseReason: "heavy_token_use" });
    expect(await shown()).toBeNull();
    await one.set({ admissionState: "active", pauseReason: null });
    expect(await shown()).toEqual([one.sessionId, null]);
    await db.insert(schema.hiddenSessions).values({
      sessionId: one.sessionId,
      hiddenId: randomUUID(),
      relation: "own",
    });
    expect(await shown()).toBeNull();
  });

  test("waits for a person for a day from when it last asked", async () => {
    const one = await asking();
    await one.asks(25);
    expect(await shown()).toBeNull();
    // It asked again since.
    await one.asks(23);
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.set({ admissionState: "stopped" });
    expect(await shown()).toBeNull();
    await one.set({ admissionState: "active" });
    await one.answered();
    expect(await shown()).toEqual([one.sessionId, null]);
    await one.turn(1, { status: "running" });
    await one.asks(0);
    expect(await shown()).toEqual([one.sessionId, null]);
  });

  test("waits as long where it was parked on the request", async () => {
    const one = await asking();
    await one.asks(23, { parkedAt: new Date() });
    await one.ended();
    await one.set({ admissionState: "paused", pauseReason: "awaiting_input" });
    expect(await shown()).toEqual([one.sessionId, null]);
    await db
      .update(schema.pendingRequests)
      .set({ resolvedAt: new Date(), settledOutcome: "expired" });
    expect(await shown()).toEqual([one.sessionId, null]);
    await db.update(schema.pendingRequests).set({ createdAt: hours(25) });
    expect(await shown()).toBeNull();
  });

  test("still proposes what it opens after it let go", async () => {
    const one = await asking();
    await one.asks(25);
    await one.opens(14);
    expect(await shown()).toEqual([one.sessionId, 14]);
  });

  test("changes nothing of one asked since, and the pull request opened last is shown", async () => {
    const before = await asking();
    await before.asks(25);
    const since = await asking();
    await before.answered();
    await before.turn(1, { status: "running" });
    await before.opens(15, { createdAt: hours(2) });
    expect(await shown()).toEqual([since.sessionId, null]);
    await since.opens(16, { createdAt: hours(1) });
    expect(await shown()).toEqual([since.sessionId, 16]);
    await before.opens(17, { createdAt: hours(0) });
    expect(await shown()).toEqual([before.sessionId, 17]);
  });

  test("is free again once the one asked last ended, whatever an earlier one does", async () => {
    const before = await asking();
    const since = await asking();
    await since.ended();
    await before.turn(1, { status: "running" });
    expect(await shown()).toBeNull();
  });

  test("is one of the last ten", async () => {
    const first = await asking();
    await first.opens(18);
    for (let n = 0; n < 9; n += 1) await store.release(key(), randomUUID());
    expect(await shown()).toEqual([first.sessionId, 18]);
    await store.release(key(), randomUUID());
    expect(await shown()).toBeNull();
  });

  test("is its own workspace's", async () => {
    const one = await asking();
    const other = await packagesWorld(db);
    await db.insert(schema.repositoryEnvironments).values({
      workspaceId: other.workspaceId,
      repositoryId,
      triedAt: new Date(),
    });
    const [theirs] = await store.list({
      workspaceId: other.workspaceId,
      viewer: other.viewer,
      minReleaseAgeDays: 7,
    });
    expect(theirs).toMatchObject({ repositoryId, session: null });
    expect(await shown()).toEqual([one.sessionId, null]);
  });

  test("is marked where the viewer does not see it", async () => {
    await asking({ seen: false });
    expect(await session()).toMatchObject({ seen: false });
  });

  test("names its agent only to whom the agent is named", async () => {
    const starter = await person(db, world.workspaceId, "member");
    const mine = { ...world, starter };
    const { sessionId } = await packagesSession(db, mine, { seen: true });
    await store.release(key(), sessionId);
    const viewer = { userId: idOf(starter), apiKeyId: null, agentIds: [] };
    const agent = async () => {
      const [row] = await store.list({
        workspaceId: world.workspaceId,
        viewer,
        minReleaseAgeDays: 7,
      });
      expect(row?.session).toMatchObject({ seen: true, sessionId });
      return row?.session?.agent;
    };
    const open = (scope: "workspace" | "private") =>
      db
        .insert(schema.agentUsage)
        .values({
          agentId: world.agentId,
          workspaceId: world.workspaceId,
          scope,
        })
        .onConflictDoUpdate({
          target: schema.agentUsage.agentId,
          set: { scope },
        });
    await open("workspace");
    expect(await agent()).toMatchObject({ id: world.agentId });
    await open("private");
    expect(await agent()).toBeNull();
  });
});

test("asked for again, it is due from then", async () => {
  await store.again(key());
  expect((await read())[0]?.askedAt).toBeInstanceOf(Date);
});
